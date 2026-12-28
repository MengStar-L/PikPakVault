package vault

import (
	"context"
	"database/sql"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// The probe and the player may use different hosts (e.g. a private frp
// tunnel and a LAN hostname). The server never sends its password to clients.
type davInput struct {
	Enabled  bool   `json:"enabled"`
	URL      string `json:"url"`
	Direct   string `json:"direct"`
	Username string `json:"username"`
	Password string `json:"password,omitempty"`
}

type davQuery interface {
	QueryRow(string, ...any) *sql.Row
}

func davRoot(raw string, direct bool) (string, error) {
	u, e := url.Parse(strings.TrimSpace(raw))
	if e != nil || len(raw) > 2048 || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.Contains(raw, "#") || strings.ContainsAny(u.Host, "\\%") {
		return "", fail(400, "请输入完整的 WebDAV 文件夹地址，账号和密码请单独填写")
	}
	ip := net.ParseIP(u.Hostname())
	if ip != nil && (ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsMulticast()) {
		return "", fail(400, "不支持此 WebDAV 地址")
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return "", fail(400, "WebDAV 地址仅支持 HTTP 或 HTTPS")
	}
	// External checks can go through an HTTP tunnel. Only the playback URL
	// is handed to clients and added to the browser's connect-src policy.
	if direct && u.Scheme == "http" && !ip.IsPrivate() {
		return "", fail(400, "内部播放地址使用 HTTP 时请填写私网 IP")
	}
	for _, part := range strings.Split(strings.Trim(u.Path, "/"), "/") {
		if part != "" && ValidName(part) != nil {
			return "", fail(400, "WebDAV 目录路径无效")
		}
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/"
	u.RawPath = ""
	return u.String(), nil
}

func (a *App) readDAV(db davQuery, id string) (davInput, error) {
	var c davInput
	var secret string
	if e := db.QueryRow("SELECT secret FROM cinema_webdav WHERE node_id=?", id).Scan(&secret); e != nil {
		return c, e
	}
	if e := a.Store.Unseal(secret, &c); e != nil {
		return c, e
	}
	err := c.validate()
	return c, err
}
func (c *davInput) validate() error {
	var e error
	if c.URL, e = davRoot(c.URL, false); e != nil {
		return e
	}
	if c.Direct, e = davRoot(c.Direct, true); e != nil {
		return fail(400, "请填写内部播放地址，使用 HTTPS 或 HTTP + 私网 IP")
	}
	if len(c.Username) > 256 || len(c.Password) > 2048 || strings.ContainsAny(c.Username, ":\r\n") || c.Username == "" && c.Password != "" {
		return fail(400, "请检查 WebDAV 账号和密码")
	}
	return nil
}
func (a *App) davSettings(db davQuery, id string, c davInput) (davInput, error) {
	c.Username = strings.TrimSpace(c.Username)
	if e := c.validate(); e != nil {
		return c, e
	}
	if c.Username != "" && c.Password == "" {
		prev, err := a.readDAV(db, id)
		// Never forward an existing credential to an edited endpoint.
		if err != nil || prev.URL != c.URL || prev.Username != c.Username || prev.Password == "" {
			return c, fail(400, "请为当前检查地址输入 WebDAV 密码")
		}
		c.Password = prev.Password
	}
	return c, nil
}
func (a *App) saveDAV(tx *sql.Tx, id string, in davInput) error {
	if !in.Enabled {
		_, err := tx.Exec("DELETE FROM cinema_webdav WHERE node_id=?", id)
		return err
	}
	c, err := a.davSettings(tx, id, in)
	if err != nil {
		return err
	}
	secret, err := a.Store.Seal(c)
	if err != nil {
		return err
	}
	_, err = tx.Exec("INSERT INTO cinema_webdav(node_id,secret) VALUES(?,?) ON CONFLICT(node_id) DO UPDATE SET secret=excluded.secret", id, secret)
	return err
}
func (a *App) davConfig(w http.ResponseWriter, r *http.Request) error {
	c, e := a.readDAV(a.Store.DB, r.PathValue("id"))
	if e != nil {
		return e
	}
	c.Password = ""
	writeJSON(w, 200, c)
	return nil
}

// Dedicated transport. Never relax the public-only PikPak media transport.
// Local IPs are intentional for NAS devices and private tunnel endpoints.
var davHTTP = &http.Client{
	Transport: &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			d := net.Dialer{Timeout: 2 * time.Second}
			host, port, e := net.SplitHostPort(addr)
			if e != nil {
				return nil, e
			}
			ips, e := net.DefaultResolver.LookupIPAddr(ctx, host)
			if e != nil {
				return nil, e
			}
			for _, v := range ips {
				if !v.IP.IsGlobalUnicast() && !v.IP.IsLoopback() {
					continue
				}
				conn, err := d.DialContext(ctx, network, net.JoinHostPort(v.IP.String(), port))
				if err == nil {
					return conn, nil
				}
			}
			return nil, errors.New("WebDAV connection failed")
		},
		DisableCompression: true, TLSHandshakeTimeout: 3 * time.Second, ResponseHeaderTimeout: 4 * time.Second, IdleConnTimeout: 30 * time.Second, MaxIdleConns: 16,
	},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (c davInput) request(ctx context.Context, method, raw string) (*http.Response, error) {
	var body io.Reader
	if method == "PROPFIND" {
		body = strings.NewReader(`<D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/></D:prop></D:propfind>`)
	}
	req, e := http.NewRequestWithContext(ctx, method, raw, body)
	if e != nil {
		return nil, e
	}
	if c.Username != "" {
		req.SetBasicAuth(c.Username, c.Password)
	}
	if method == "PROPFIND" {
		req.Header.Set("Depth", "0")
		req.Header.Set("Content-Type", "application/xml; charset=utf-8")
	}
	req.Header.Set("Accept-Encoding", "identity")
	res, e := davHTTP.Do(req)
	if e != nil {
		if errors.Is(e, http.ErrSchemeMismatch) {
			return nil, fail(502, "该端口返回了 HTTP 响应，请检查外部地址的协议和端口。若服务仅支持 HTTP，请手动改用 http://")
		}
		if req.URL.Scheme == "http" {
			return nil, fail(502, "WebDAV 连接失败，请检查外部地址、端口和网络")
		}
		return nil, fail(502, "WebDAV 连接失败，请检查网络、地址和 HTTPS 证书")
	}
	return res, nil
}

func (a *App) davTest(w http.ResponseWriter, r *http.Request) error {
	var in davInput
	if e := decode(r, &in); e != nil {
		return e
	}
	c, e := a.davSettings(a.Store.DB, r.PathValue("id"), in)
	if e != nil {
		return e
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	res, e := c.request(ctx, "PROPFIND", c.URL)
	if e != nil {
		return e
	}
	defer res.Body.Close()
	if res.StatusCode == 401 || res.StatusCode == 403 {
		return fail(400, "WebDAV 认证失败或无权读取目录")
	}
	if res.StatusCode != 207 {
		return fail(400, fmt.Sprintf("请检查目录和 PROPFIND 支持情况（HTTP %d）", res.StatusCode))
	}
	var doc struct {
		XMLName xml.Name   `xml:"multistatus"`
		Folders []struct{} `xml:"response>propstat>prop>resourcetype>collection"`
	}
	if xml.NewDecoder(io.LimitReader(res.Body, 256<<10)).Decode(&doc) != nil || len(doc.Folders) == 0 {
		return fail(400, "未找到可读的 WebDAV 文件夹")
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
	return nil
}

type davFile struct {
	config      davInput
	url, direct string
	video       cinemaVideo
}

func (a *App) davFile(ctx context.Context, id, account string) (davFile, bool) {
	v, f, e := a.cinemaItem(ctx, id)
	if e != nil || !f.WebDAV || len(v.relative) == 0 || v.Size <= 0 {
		return davFile{}, false
	}
	c, e := a.readDAV(a.Store.DB, f.ID)
	if e != nil || account != a.active() {
		return davFile{}, false
	}
	parts := make([]string, len(v.relative))
	for i, s := range v.relative {
		if ValidName(s) != nil {
			return davFile{}, false
		}
		parts[i] = url.PathEscape(s)
	}
	rel := strings.Join(parts, "/")
	return davFile{config: c, url: c.URL + rel, direct: c.Direct + rel, video: v}, true
}

// Check metadata only. The external endpoint never supplies playback bytes.
func (f davFile) matches(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, 2400*time.Millisecond)
	defer cancel()
	res, err := f.config.request(ctx, "HEAD", f.url)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	typ := strings.ToLower(res.Header.Get("Content-Type"))
	if strings.HasPrefix(typ, "text/") || strings.Contains(typ, "xml") || strings.Contains(typ, "json") {
		return false
	}
	return res.StatusCode == 200 && res.ContentLength == f.video.Size && (res.Header.Get("Content-Encoding") == "" || res.Header.Get("Content-Encoding") == "identity")
}

// Browser playback only needs the configured private HTTP hosts.
func (a *App) davConnectSources() string {
	rows, err := a.Store.DB.Query("SELECT secret FROM cinema_webdav ORDER BY node_id")
	if err != nil {
		return ""
	}
	defer rows.Close()
	seen := map[string]bool{}
	var sources string
	for rows.Next() {
		var secret string
		var c davInput
		if rows.Scan(&secret) != nil || a.Store.Unseal(secret, &c) != nil || c.validate() != nil {
			continue
		}
		if u, err := url.Parse(c.Direct); err == nil && u.Scheme == "http" && !seen[u.Host] {
			sources += " http://" + u.Host
			seen[u.Host] = true
		}
	}
	return sources
}
