# 文档要求：

在每一层每一个子package下编写DESIGN.md，介绍子包下的架构设计，但不要过度介绍再下一级子package。

# 代码风格要求

1. 编写适量注释
2. 允许长行

# Workers Durable Object 与 KV 使用要求

1. 尽可能降低请求的次数，预期为每个api call最多触发1次Durable Object req和1次KV read req
2. 清理类的任务不要在request的时候做，优先使用cron trigger