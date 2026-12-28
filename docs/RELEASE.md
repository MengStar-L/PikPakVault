## PikPak Vault v0.3.23

- 影视库的 WebDAV 外部检查地址支持 HTTP 域名和公网 IP。使用 frp 转发 HTTP 服务时，可填写 `http://frp.example.com:5000/` 并测试连接。
- 如果 HTTPS 检查收到 HTTP 响应，页面会提示核对协议和端口。程序不会自动降级，更换外部地址或协议后需重新输入密码。
- HTTP 会明文传输文件路径和登录凭据，公网建议使用 HTTPS 或私有隧道。
- 内部播放地址仍支持 HTTPS 或 HTTP 私网 IP。已适配 WebDAV 的安卓客户端无需更新。
