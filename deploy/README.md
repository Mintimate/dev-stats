# DevStats 容器部署

容器使用 Node.js 24 分发静态文件、处理流式请求并管理 Go 子进程。Go 仅监听容器内的 `127.0.0.1:9000`。Makers 原入口仍可单独使用。

## 本机验证

准备项目根目录的 `.env`，变量见 [环境变量配置](../README.md#环境变量配置)。生产环境请使用项目专用的 GitHub、CNB 和模型凭据。启用登录时指定 `PUBLIC_SITE_URL`、`TDP_OIDC_REDIRECT_URI` 和原有的 OIDC 配置。仅在运行时传递密钥。

```sh
docker build -t dev-stats .
docker run --rm --read-only --cap-drop ALL --env-file .env \
  -v dev-stats-data:/app/data -p 127.0.0.1:8080:8080 dev-stats
```

`GET /healthz` 检查 Node 和 Go，并返回版本。检查首页、`/u/github/Mintimate`、`/api?username=Mintimate`、`/api/auth/tdp/status` 和 Agent 的开始与停止。开发时可用 Node.js 24 和满足 `cloud-functions/go.mod` 的 Go 执行 `npm ci && npm run build:container && npm run test:container`，集成测试需要本机 9000 端口空闲。

## 发布和更新

1. 在目标提交推送 `docker-vX.Y.Z`。CNB 运行 Go 和 Node 测试、构建 linux/amd64 镜像并在离线容器内检查健康状态。通过后发布版本镜像和 `latest`。候选版 `docker-vX.Y.Z-rc.N` 只发布候选镜像。
2. 首次安装使用 [Compose 模板](./compose.yml)。在 iSrvd 单机容器页面填写项目 `.env`，其中 `DEV_STATS_VERSION` 取已验证的 `版本@sha256:摘要`。网关和服务应加入现有 `nexus-net`。将域名反代到 `dev-stats:8080`，保留 Host、Cookie、查询参数和 SSE 流，禁用登录、Agent 和健康检查缓存。模板只允许内网访问。仅在直接代理可靠设置客户端地址时启用 `TRUST_PROXY=1`。
3. 生产更新使用 [CNB 标签部署](https://docs.cnb.cool/zh/build/deploy)。在[密钥仓库](https://docs.cnb.cool/zh/repo/secret)配置 `dev-stats-isrvd.yml` 中的 `ISRVD_URL` 和 `ISRVD_TOKEN`，仅授权目标仓库、正式版标签、`tag_deploy.production` 事件和[部署插件](https://cnb.cool/bring/tools/isrvddeploy)。部署账号需要查版本、列容器和重部署 Compose 的权限。使用自己的仓库时同步替换密钥引用和镜像路径。
4. 在正式标签上选择「部署 → production」。流水线先校验平台、版本与源码提交，再按摘要更新 `dev-stats` 项目的 `app` 服务。确认健康检查版本正确后验证业务。回滚可重新部署上一个正式标签。

## 数据和切换

单实例使用命名卷持久化 `/app/data/dev-stats.sqlite`，目录需允许容器用户 UID 1000 写入。会话取消状态保存在当前进程中。不要并行启动多个应用副本或在重新部署时删除数据卷。备份时使用 SQLite 在线备份或停止服务后备份整个卷。

iSrvd 可能直接使用 Compose 的卷名，模板显式使用 `dev-stats-data` 防止与其他服务共用。已有该卷时可以将其声明为 `external: true`。若通过附加 ZIP 上传独立的 `runtime.env`，请将 `env_file` 改为 `[runtime.env]`，限制文件为仅管理员可读。上传的数据库也可能仅管理员可读，首装时先将其导入专用卷，避免容器直接依赖该文件。

从 Makers 切换时，在受控环境通过 Blob SDK 读取 `stats-agent-analysis-cache` 的 `analysis/` 和 `leaderboard/`。用 [SQLite 适配器](../server/blob.ts) 的 `setJSON` 写入同名存储，保留旧快照和删除标记。跳过限流、租约和临时证据。快照只用于服务端初始化，禁止放入镜像或公开目录。核对两端榜单和公开画像后切换 DNS，保留原始记录和原站以便回退。
