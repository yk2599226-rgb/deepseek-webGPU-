import {
  AutoTokenizer, // 文本分词器
  AutoModelForCausalLM, // 模型
  TextStreamer,//文本流式输出
  InterruptableStoppingCriteria,//中断生成 条件 设置一个中断条件，每次预测一个token 检测这个值，停下来
} from "@huggingface/transformers";

//
class TextGenerationPipeline {
  static model_id = "onnx-community/DeepSeek-R1-Distill-Qwen-1.5B-ONNX";
// ??= 空合并运算符，如果左侧为 null 或 undefined，就赋值右侧的值
// 这里使用 ??= 来确保 tokenizer 和 model 只被实例化一次
  static async getInstance(progress_callback = null) {
    this.tokenizer ??= AutoTokenizer.from_pretrained(this.model_id, {
      progress_callback,
    });

    this.model ??= AutoModelForCausalLM.from_pretrained(this.model_id, {
      // 我们使用 q4f16 数据类型，因为它在 webgpu 上运行时更有效率
      dtype: "q4f16",
      device: "webgpu",
      progress_callback,
    });

    return Promise.all([this.tokenizer, this.model]);
  }
}
// 创建中断生成条件
const stopping_criteria = new InterruptableStoppingCriteria();
let past_key_values_cache = null;
// 生成文本的函数
async function generate(messages) {
  // 开始生成文本之前要获得tokenizer 和 model
  const [tokenizer, model] = await TextGenerationPipeline.getInstance();

  // 应用聊天模板，将消息转换为模型输入
  // apply_chat_template 按照相应的模板，将消息转换为模型输入 分词的输入是字符串
  // deepseek 模型特定的模板，由json数组变成了字符串
  const inputs = tokenizer.apply_chat_template(messages, {
    add_generation_prompt: true,//在末尾添加assistant\n 模型就知道从这里开始回答
    return_dict: true,// 返回字典格式的输入 返回一个注意力掩码
  });

  // 思考部分 推理部分 生成部分 deepseek 是推理式的大模型 
  const [START_THINKING_TOKEN_ID, END_THINKING_TOKEN_ID] = tokenizer.encode(
    "<think></think>",
    { add_special_tokens: false },
  );

  // 状态 分为思考和回答
  let state = "thinking"; // 'thinking' or 'answering'
  // 开始时间
  let startTime;
  // 生成的token 数量
  let numTokens = 0;
  // 生成速度 单位 token/秒
  let tps;

  // 生成token 回调函数
  // 每次生成一个token 都会调用这个函数
  const token_callback_function = (tokens) => {
    startTime ??= performance.now();

    if (numTokens++ > 0) {
      tps = (numTokens / (performance.now() - startTime)) * 1000;
    }
    // 当生成的token 是结束思考的token 时，状态切换为回答
    if (tokens[0] == END_THINKING_TOKEN_ID) {
      state = "answering";
    }
  };
  // 回调函数 将生成的文本发送到主线程
  const callback_function = (output) => {
    self.postMessage({
      status: "update",
      output,
      tps,
      numTokens,
      state,
    });
  };

  //  实例化一个文本流式输出的类
  const streamer = new TextStreamer(tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function,
    token_callback_function,
  });
  // 向主线程传输数据，通知主线程开始生成文本
  self.postMessage({ status: "start" });

  // 调用模型生成文本
  const { past_key_values, sequences } = await model.generate({
    // 输入
    ...inputs,
    // past_key_values: past_key_values_cache,
    do_sample: false,
    max_new_tokens: 2048,
    streamer,
    stopping_criteria,
    return_dict_in_generate: true,
  });
  // 缓存past_key_values 用于下一次生成
  past_key_values_cache = past_key_values;

  // 解码生成的token
  // batch_decode 方法将 token 序列转换为文本
  const decoded = tokenizer.batch_decode(sequences, {
    skip_special_tokens: true,
  });
  // 发送生成的文本到主线程
  self.postMessage({
    status: "complete",
    output: decoded,
  });



}
// 监听消息事件
self.addEventListener("message", async (e) => {
    // 从消息中提取消息类型和 data（主线程发送的字段名是 type）
    // 这里 type 是一个字符串，data 是一个对象
  const { type, data } = e.data;
//   检查webgpu是否支持
  async function check() {
  try {
    // BOM 浏览器对象模型 navigator 是BOM里面的非常重要的对象，window.navigator浏览器全局对象，用来暴露当前浏览器 / 设备本身的能力、信息
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
        // 抛出错误
      throw new Error("当前的设备不支持webgpu");
    }

  } catch (e) {
    self.postMessage({
      status: "error",
      data: e.toString(),
    });
  }
}
async function load() {
  // 加载模型的代码
  // 发送信息到主线程  
  self.postMessage({
    status: "loading",
    data: "Loading model...",
  });
  // 加载模型
  const [tokenizer, model] = await TextGenerationPipeline.getInstance((x) => {
    // We also add a progress callback to the pipeline so that we can
    // track model loading.
    self.postMessage({
      status: x.status,
      data: x,
    });
  });
  //编译着色器和预热模型
  self.postMessage({
    status: "loading",
    data: "Compiling shaders and warming up model...",
  });
  // 利用一个假的输入来预热模型，确保模型在 webgpu 上运行时不会报错
  // a 手动分词 
  const inputs = tokenizer("a");
  // 第哦啊用 generate 方法生成文本
  // max_new_tokens 生成文本长度
  await model.generate({ ...inputs, max_new_tokens: 1 });
  self.postMessage({ status: "ready" });
}
function interrupt() {
  stopping_criteria.interrupt();
  // 中断生成的代码
}
function reset() {
  past_key_values_cache = null;
  stopping_criteria.reset();
  // 重置生成的代码
}
  switch (type) {
    // 检查webgpu是否支持
    case "check":
      check();
      break;
    // 加载模型
    case "load":
      load();
      break;
    // 生成文本
    case "generate":
      stopping_criteria.reset();
      generate(data);
      break;
    // 中断生成
    case "interrupt":
      stopping_criteria.interrupt();
      break;
    // 重置生成
    case "reset":
      past_key_values_cache = null;
      stopping_criteria.reset();
      break;
  }
});