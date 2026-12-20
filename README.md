# webgpu-deepseek
什么是huggingFace AI圈最火的开源大模型社区，有开源的模型，有开源的数据集，
国内对标huggingFace的是modelscope 

它推出了一个 transform.js 的库 
web访问 大模型 id 可以远程下载 访问 执行nlp 任务
场景


deepseek有 deepseek-r1-distill-qwen 1.5B 文件上传到huggingFace 上
-> transform.js-> load -> web 下载到浏览器本地(一开始比较慢) ->  后面有浏览器缓存
->webgpu(新特性，兼容性) -> nlp 任务


## 第一步 安装一下依赖
package.json 中添加依赖
"@huggingface/transformers": "3.7.1" 在node里面就能用，它一个是js的SDK，可以让我们调用这个网址的开源大模型 有js 和python两个版本
"marked": "^15.0.5" 是一个markdown解析器，可以将markdown转换为html aigc返回的文本都是markdown格式的比如说代码加粗，加斜体，加下划线等格式的，为什么返回这个格式，美观简洁，token开销小，是一个最简单，最简洁的带有格式的文本

## 第二步 引入webworker
个人介绍 聊一下自己的项目 webgpu-deepseek项目
怎么学习？ 《你不知道的javascript》 掘金社区，github看开源项目的源码 输出内容到社区，关注一些高质量博主

## !!(navigator as any).gpu
一开始报错的原因，技术比较新，实验阶段的属性，ts 没有很好的识别 navigator.gpu 属性
介绍你对ts的理解和学习

navigator as any 
as 类型断言
any 是任意类型 ts 的原生类型 不要乱用，会泛滥。
用于忽略ts的类型检查
别的方案？
ts 里 有专门的类型声明文件 @types/webgpu 本质是缺少类型声明文件
pnpm i -D @webgpu/types 安装类型声明文件
-D 表示开发依赖 不会打包到生产环境 开发阶段用ts 代码打包后其实是js代码 ts代码没有办法到前端运行
ts 的配置文件 tsconfig.app.json 中添加 @webgpu/types 类型声明文件

## 设计模式
OOP面向对象编程 总结出来的23中解决特定问题的模式
数据结构，ADT 
面向设计，而不是实现，Design Pattern 

### 单例模式
类只实例化一次，全局只有一个实例
用于解决全局变量问题，以及全局状态问题
这里使用单例模式，是因为加载模型是极其昂贵的操作，单例模式确保了模型只加载一次，避免了重复加载。
避免同时加载多个模型，导致显卡爆掉


## load 过程
- 空值合并运算符
  ??= 用于在变量为null或undefined时，赋值给变量
  如果变量为false 或者其他值，保持变量的原始值
  AutoTokenizer.from_pretrained() 开销比较大
- web 端 异步下载
  AutoTokenizer.from_pretrained promise
  文件比较大，文件的chunk 慢慢到达，提供一个process_callback 回调函数，用于处理每个chunk
  AutoModelForCausalLM.from_pretrained promise 异步下载
  promise.all([tokenizer, model]) 等待tokenizer 和 model 都下载完成，再执行后续操作
  会不停的调用process_callback 回调函数，用于处理每个chunk 
  callback 像前端发送 文件下载的几个状态 有：loading,ready状态
  没有ready 是不能只用输入框的
### load 过程中有两个状态
- loading 状态下，页面会显示一个进度条 主线程会收到status=loading
  进度条的实现：
  在worker里面下载文件，会调用process_callback 回调函数
  每回调一次都会传数据到主线程 
  self.postMessage({
      status: x.status,
      data: x,
    });
 其中data里面包含了loaded和total 可以算出 下载进度的百分比 
 x.status 有三个取值 initiate 开始下载某个文件，progress 下载中，done 下载完成
  当进度条跑完后，会显示加载着色器和预热模型
  实现方法就是 用最少的一次token完成一次前向传播
  着色器 = GPU 上的函数；编译着色器 = 把模型里的每个算子翻译成显卡能执行的指令；预热 = 提前触发这套翻译，避免用户第一次提问时才发现慢
  随后向主线程传递 模型ready的信息

stopping_criteria 中断生成条件  有两个实例
- reset  重置生成条件
  - 
- interrupt 中断生成条件
  - interrupted 设置为true llm 实例的属性 每次生成token 时都会检测

past_key_values_cache cache 缓存命中 大模型命中缓存会特别快
这个值 为缓存KV-cache 储存每轮推理注意力键值；复用它可省去重复计算，加速后续生成，降低webDPU算力开销
每次对话都会进行KV计算 注意力计算 大量的算力消耗 下一次计算的时候 会复用之前的计算结果，避免重复计算，提高效率
generate 当刚开始生成时，调用reset 方法 重置生成条件  再调用generate函数
interrupt 当生成到某个token 时，调用interrupt 方法 中断生成条件
reset 选择重新生成时，调用reset 方法 past_key_values_cache 设置为0  

generate 函数实现：
用useEffect 监听messages 变化，当messages 变化时，调用generate函数
后面大括号加上 [messages, isRunning] 只有当messages 变化时，才会调用generate函数
实现
- 先获得分词器和模型 把消息数组拼成模型对应的模板，再进行分词得到id 和 掩码 generate 只认id 所以要怎么转换
- 区分思考输出和回答输出，因为deepseek 是个思考模型，思考输出和回答输出是不同的，所以要区分一下
- 创建两个回调函数 token_callback_function 用于处理每个token 生成的回调函数 每次回调计算一次tps 和 numTokens
- callback_function 用于处理所有token 生成的回调函数 将生成的文本发送到主线程
- 生成阶段 创建流式输出实例 调用模型生成文本 decoded 将token序列转换成文本 最后发送文本到主线程



