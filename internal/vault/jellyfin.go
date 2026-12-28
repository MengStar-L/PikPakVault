package vault

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type jfObject map[string]any

const jfTicks = 10000000

func jfID(kind, key string) string { return tokenHash("jellyfin/" + kind + "/" + key)[:32] }

// Vault generates 16-byte hex IDs. Reuse them for fast progress updates.
// Keep compatibility with older nodes that have non-UUID identifiers.
func jfVideoID(node string) string {
	if len(node) == 32 && node == strings.ToLower(node) {
		if _, err := hex.DecodeString(node); err == nil {
			return node
		}
	}
	return jfID("video", node)
}
func jfClean(s string) string { return strings.ToLower(strings.ReplaceAll(s, "-", "")) }
func jfUser(server string) jfObject {
	return jfObject{
		"Name": "vault", "Id": jfID("user", server), "ServerId": server,
		"HasPassword": true, "HasConfiguredPassword": true, "HasConfiguredEasyPassword": false,
		"Configuration": jfObject{
			"PlayDefaultAudioTrack": true, "DisplayMissingEpisodes": false,
			"GroupedFolders": []string{}, "SubtitleMode": "Default",
			"DisplayCollectionsView": false, "EnableLocalPassword": false,
			"OrderedViews": []string{}, "LatestItemsExcludes": []string{}, "MyMediaExcludes": []string{},
			"HidePlayedInLatest": false, "RememberAudioSelections": true,
			"RememberSubtitleSelections": true, "EnableNextEpisodeAutoPlay": true,
		},
	}
}
func (a *App) jellyfinLogin(w http.ResponseWriter, r *http.Request) error {
	var input struct{ Username, Pw string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&input) != nil || !strings.EqualFold(input.Username, "vault") || len(input.Pw) > 256 || !passwordOK(input.Pw, a.Store.Get("password")) {
		return fail(401, "请输入 vault 和网页访问密码")
	}
	token, server := ID()+ID(), jfID("server", a.Store.Get("instance"))
	if _, err := a.Store.DB.Exec(`INSERT INTO sessions(id,csrf,expires) VALUES(?,?,?)`, "jf:"+tokenHash(token), a.active(), now()+30*86400); err != nil {
		return err
	}
	_, _ = a.Store.DB.Exec(`DELETE FROM sessions WHERE expires<?`, now())
	writeJSON(w, 200, jfObject{"User": jfUser(server), "ServerId": server, "AccessToken": token})
	return nil
}

var jfTokenPattern = regexp.MustCompile(`(?i)(?:^|[ ,])token\s*=\s*"?([a-f0-9]{64})"?(?:,|\s|$)`)

func jfToken(r *http.Request) string {
	for _, key := range []string{"X-Emby-Token", "X-MediaBrowser-Token"} {
		if t := r.Header.Get(key); t != "" {
			return t
		}
	}
	for _, key := range []string{"Authorization", "X-Emby-Authorization"} {
		if parts := jfTokenPattern.FindStringSubmatch(r.Header.Get(key)); parts != nil {
			return parts[1]
		}
	}
	return ""
}

// Mobile image loaders and players issue separate requests without SDK
// headers. Give them resource-specific URLs, never the login token. Scope
// remains tied to the original account, session lifetime and current library.
type jfSession struct {
	id, account, server string
	key                 []byte
}

func (s jfSession) sign(scope, item, body string) string {
	mac := hmac.New(sha256.New, s.key)
	mac.Write([]byte("vault-media-v1/" + scope + "/" + item + "/" + body))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}
func (s jfSession) ticket(scope, item, node string) string {
	return s.versionedTicket(scope, item, node, "")
}
func (s jfSession) versionedTicket(scope, item, node, revision string) string {
	body := s.id + "." + strconv.FormatInt(now()/3600+12, 10) + "." + base64.RawURLEncoding.EncodeToString([]byte(node))
	if revision != "" {
		body += "." + revision
	}
	return body + "." + s.sign(scope, item, body)
}
func (s *jfSession) verify(scope, item, ticket string) string {
	if len(ticket) > 1024 {
		return ""
	}
	parts := strings.Split(ticket, ".")
	if len(parts) != 4 && !(scope == "image" && len(parts) == 5 && len(parts[3]) == 16) {
		return ""
	}
	body := strings.Join(parts[:len(parts)-1], ".")
	if !hmac.Equal([]byte(parts[len(parts)-1]), []byte(s.sign(scope, item, body))) {
		return ""
	}
	exp, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || now()/3600 >= exp {
		return ""
	}
	node, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return ""
	}
	s.id = parts[0]
	return string(node)
}
func (a *App) jellyfinHandler(login func(http.ResponseWriter, *http.Request) error) func(http.ResponseWriter, *http.Request) error {
	return func(w http.ResponseWriter, r *http.Request) error {
		w.Header().Set("Cache-Control", "private, no-store")
		route := strings.ToLower(strings.Trim(r.URL.Path, "/"))
		p := strings.Split(route, "/")
		read := r.Method == "GET" || r.Method == "HEAD"
		s := jfSession{server: jfID("server", a.Store.Get("instance")), key: a.Store.key}
		send := func(v any) error { writeJSON(w, 200, v); return nil }
		info := jfObject{"Id": s.server, "ServerName": "PikPak Vault", "ProductName": "PikPak Vault", "Version": "12.0.0", "VaultVersion": Version, "StartupWizardCompleted": true}
		if read {
			switch route {
			case "system/info/public":
				return send(info)
			case "branding/configuration":
				return send(jfObject{"LoginDisclaimer": "PikPak Vault · vault / 网页访问密码", "SplashscreenEnabled": false})
			case "quickconnect/enabled":
				return send(false)
			case "users/public":
				return send([]jfObject{jfUser(s.server)})
			}
		}
		if route == "system/ping" && (read || r.Method == "POST") {
			return send("Jellyfin Server")
		}
		if route == "users/authenticatebyname" && r.Method == "POST" {
			return login(w, r)
		}
		query := url.Values{}
		for key, values := range r.URL.Query() {
			query[strings.ToLower(key)] = values
		}
		scope, item, node := "", "", ""
		if read && len(p) >= 3 {
			item = jfClean(p[1])
			if p[0] == "items" && p[2] == "images" && len(p) >= 4 && (p[3] == "primary" || p[3] == "backdrop") {
				scope = "image"
				node = s.verify(scope, item, query.Get("tag"))
			} else if p[0] == "videos" && (p[2] == "stream" || strings.HasPrefix(p[2], "stream.") || p[2] == "webdav" && len(p) == 3) {
				scope = "stream"
				node = s.verify(scope, item, query.Get("mediasourceid"))
			}
		}
		if s.id == "" {
			if t := jfToken(r); t != "" {
				s.id = tokenHash(t)
			}
		}
		var expires int64
		if s.id == "" || a.Store.DB.QueryRow(`SELECT csrf,expires FROM sessions WHERE id=?`, "jf:"+s.id).Scan(&s.account, &expires) != nil || expires <= now() || s.account != a.active() {
			return fail(401, "请重新登录 PikPak Vault")
		}
		if read {
			switch route {
			case "system/info":
				return send(info)
			case "users/me", "users/" + jfID("user", s.server):
				return send(jfUser(s.server))
			case "devices/options":
				return send(jfObject{"CustomName": "Findroid"})
			}
			if p[0] == "mediasegments" {
				return send(jfPage([]jfObject{}, 0, 0))
			}
		} else if r.Method == "POST" {
			switch route {
			case "sessions/logout":
				if _, err := a.Store.DB.Exec(`DELETE FROM sessions WHERE id=?`, "jf:"+s.id); err != nil {
					return err
				}
				w.WriteHeader(204)
				return nil
			case "sessions/capabilities", "sessions/capabilities/full", "sessions/playing/ping", "sessions/viewing":
				w.WriteHeader(204)
				return nil
			case "sessions/playing", "sessions/playing/progress", "sessions/playing/stopped":
				return a.jfProgress(w, r, s, route)
			}
		}
		if scope == "stream" && p[2] == "webdav" {
			// Only the ticket for this specific movie/episode can resolve its LAN path.
			if node == "" || jfVideoID(node) != item {
				return fail(401, "播放凭证无效")
			}
			f, ok := a.davFile(r.Context(), node, s.account)
			if !ok || !f.matches(r.Context()) {
				return send(jfObject{"available": false})
			}
			fresh, ok := a.davFile(r.Context(), node, s.account)
			if !ok || fresh.config != f.config || fresh.url != f.url || fresh.video.Size != f.video.Size || fresh.video.Revision != f.video.Revision {
				return fail(409, "文件或目录设置已变化")
			}
			if a.Store.DB.QueryRow("SELECT expires FROM sessions WHERE id=? AND csrf=?", "jf:"+s.id, s.account).Scan(&expires) != nil || expires <= now() {
				return fail(401, "请重新登录 PikPak Vault")
			}
			return send(jfObject{"available": true, "url": f.direct, "root": f.config.Direct, "username": f.config.Username, "size": f.video.Size})
		}
		if scope != "" && node != "" {
			if scope == "image" && item == jfVideoID(node) {
				scope = "video-image"
			}
			return a.jfMedia(w, r, s, scope, node)
		}
		lib, err := a.cinemaLibrary(r.Context())
		if err != nil {
			return err
		}
		if lib.AccountID != s.account {
			return fail(409, "账号已变化")
		}
		catalog := newJFCatalog(lib, s)
		if scope != "" {
			x := catalog.byID[item]
			if x == nil || len(x.videos) == 0 || scope == "stream" && !x.playable() {
				return fail(404, "影片不存在")
			}
			if scope == "image" && x.kind == "Episode" {
				scope = "video-image"
			}
			return a.jfMedia(w, r, s, scope, x.videos[0].ID)
		}
		if len(p) == 3 && p[0] == "useritems" && p[2] == "userdata" && (read || r.Method == "POST") {
			x := catalog.byID[jfClean(p[1])]
			if x == nil {
				return fail(404, "影片不存在")
			}
			if read {
				return send(x.userData())
			}
			return a.jfSync(w, r, x, s.account)
		}
		if len(p) == 2 && (p[0] == "userfavoriteitems" || p[0] == "userplayeditems") && (r.Method == "POST" || r.Method == "DELETE") {
			return a.jfMark(w, r, catalog.byID[jfClean(p[1])], p[0] == "userfavoriteitems", s.account)
		}
		if len(p) == 3 && p[0] == "items" && p[2] == "playbackinfo" && (read || r.Method == "POST") {
			x := catalog.byID[jfClean(p[1])]
			if x == nil || !x.playable() {
				return fail(404, "影片不存在")
			}
			return send(jfObject{"MediaSources": []jfObject{x.source(s)}, "PlaySessionId": ID()})
		}
		if !read {
			return fail(405, "不支持此操作")
		}
		if len(p) == 2 && p[0] == "items" && p[1] != "latest" && p[1] != "suggestions" {
			x := catalog.byID[jfClean(p[1])]
			if x == nil {
				return fail(404, "影片不存在")
			}
			// The Android client may open a title before the web library or
			// its poster has been loaded. Resolve just this title on demand.
			if x.kind != "CollectionFolder" && x.kind != "Episode" && len(x.videos) > 0 {
				video := x.videos[0]
				if video.LookupKey != "" && !video.Matched {
					var matched matchResult
					if a.matchFilm(r.Context(), video.ID, matchInput{}, &matched) == nil && matched.Metadata != nil {
						catalog.metadata[video.LookupKey] = matched.Metadata
						if x.kind == "Movie" || x.kind == "Series" {
							x.name = matched.Metadata.Name
						}
						if x.series != "" && video.Season == 1 {
							catalog.byID[x.series].name = matched.Metadata.Name
						}
					}
				}
			}
			a.jfEpisodes(r.Context(), catalog, []*jfItem{x}, true)
			return send(x.dto(catalog))
		}
		return catalog.list(w, route, p, query, func(items []*jfItem, detail bool) { a.jfEpisodes(r.Context(), catalog, items, detail) })
	}
}

// Only explicit episode lists and detail requests start metadata lookups.
// Home and resume rows reuse warm seasons without waiting for providers.
func (a *App) jfEpisodes(ctx context.Context, c *jfCatalog, items []*jfItem, detail bool) {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	seasons := map[string]episodeList{}
	for _, x := range items {
		if x.kind != "Episode" {
			continue
		}
		v := x.videos[0]
		if v.LookupKey == "" || v.Episode == 0 || v.Season == 0 {
			continue
		}
		key := x.season + "/" + v.LookupKey
		list, ok := seasons[key]
		if !ok {
			f := c.metadata[v.LookupKey]
			if detail && f == nil && !v.Matched && ctx.Err() == nil {
				var res matchResult
				if a.matchVideo(ctx, v, matchInput{}, &res) == nil && res.Metadata != nil {
					f = res.Metadata
					c.metadata[v.LookupKey] = f
					if v.Season == 1 {
						c.byID[x.series].name = f.Name
					}
				}
			}
			if f != nil {
				if detail {
					list = a.catalog.seasonEpisodes(ctx, f, v.Season)
				} else {
					list, _ = a.catalog.cachedEpisodes(episodeKey(f, v.Season))
				}
				list = a.localizeEpisodes(f, v.Season, list, detail, false).Episodes
			}
			seasons[key] = list
		}
		x.episode = list[v.Episode]
		if x.episode.Name != "" {
			x.name = x.episode.Name
		}
	}
}
