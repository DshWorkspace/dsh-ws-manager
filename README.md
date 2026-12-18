# <img src="assets/workspace-manager-icon.svg" width="30" height="30" alt=""> DSH Workspace Manager

在 DeepSeek Harness Web 的「视图选项」里选择「按分组」，把不同路径的工作区放进同一个分组。支持嵌套、多选移动、工作区副本，以及可选的「最近项目」和「最近会话」。同一个 Host 上的设备共享分组和置顶。

工作区和会话可以分别按最近活动或手动顺序排列。切回原生工作区树时，仍按路径显示父子关系。

可单独安装。搭配 `dsh-for-codex` 时，原生 DSH、Codex、聚合页和独立 ACP 页复用同一目录的分组和置顶，各页原生手动顺序分别保留。

搭配支持分组计数的 `dsh-workspace-pulse` 时，折叠普通分组、「最近项目」和「最近会话」可查看未读和运行中的会话数。组内重复引用的会话只计一次。

已在 DSH Web `0.3.0-rc.2` 验证。[安装指南](manual/安装指南.md)
