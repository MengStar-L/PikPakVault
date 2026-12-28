package vault

import (
	"context"
	"database/sql"
	"net/http"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// A library is a view onto local node IDs. Moving an item changes its membership
// without copying bindings, creating sources, or enumerating a PikPak drive.
type cinemaFolder struct {
	ID       string `json:"id"`
	Path     string `json:"path"`
	Kind     string `json:"kind"`
	Online   bool   `json:"online"`
	Inactive bool   `json:"inactive"`
	WebDAV   bool   `json:"webdav,omitempty"`
}

type cinemaVideo struct {
	Node
	Folder      string `json:"folder"`
	Title       string `json:"title"`
	Year        string `json:"year,omitempty"`
	Series      bool   `json:"series"`
	Season      int    `json:"season,omitempty"`
	Episode     int    `json:"episode,omitempty"`
	Group       string `json:"group"`
	LookupKey   string `json:"lookup,omitempty"`
	MatchReason string `json:"match_reason,omitempty"`
	Matched     bool   `json:"matched"`
	WebDAV      bool   `json:"webdav,omitempty"`
	relative    []string
}

var (
	videoExt       = regexp.MustCompile(`(?i)\.(mp4|mkv|avi|mov|webm|m4v|ts|m2ts|wmv|flv|mpg|mpeg|rmvb|ogv|3gp)$`)
	episodeRE      = regexp.MustCompile(`(?i)(?:s([0-9]{1,2})[ ._-]*|(?:^|\b|[._ -]))e(?:p)?[ ._-]*([0-9]{1,4})(?:[^0-9]|$)|第 *([0-9零〇一二两三四五六七八九十百]{1,5}) *[集话話回]`)
	numberRE       = regexp.MustCompile(`(?:^|[ ._-]|\[)([0-9]{1,3})(?:\]|$|[ ._-]|\[)`)
	seasonRE       = regexp.MustCompile(`(?i)(?:^|[ ._-]|\b)s(?:eason)?[ ._-]*([0-9]{1,2})$|第 *([0-9零〇一二两三四五六七八九十]{1,3}) *[季部]$`)
	orderRE        = regexp.MustCompile(`^(?:0[0-9][ 、._-]+|[0-9]{1,2}[、_-] *|[（(][0-9]{1,2}[）)] *)`)
	packOrderRE    = regexp.MustCompile(`^[0-9]{1,2}[ .、_-]+`)
	spinoffRE      = regexp.MustCompile(`^(.+?)(?:番外篇?|外传|外傳)(?: *[：:之-] *)?(.+)$`)
	suffixSeasonRE = regexp.MustCompile(`^(.*\p{Han}) *([1-9][0-9]?)$`)
	seasonPackRE   = regexp.MustCompile(`(?i)(?:[0-9] *[-~至到] *[0-9]+ *季|全[0-9]+季|S[0-9]{1,2} *[-~] *S?[0-9]{1,2})`)
	extraRE        = regexp.MustCompile(`番外|特别篇|特別篇|外传|外傳|剧场版|劇場版|电影|電影`)
	yearRE         = regexp.MustCompile(`(?:^|[^0-9])((?:19|20)[0-9]{2})(?:[^0-9]|$)`)
	releaseRE      = regexp.MustCompile(`(?i)(?:^|[ ._\[(-])(?:[0-9]{3,4}[pi]|4k|8k|uhd|web[ ._-]?(?:dl|rip)|bluray|blu-ray|bdrip|brrip|dvdrip|remux|hevc|[xh]\.?26[45]|av1|hdr10?|aac|中文字幕|简中|繁中)(?:\b|$).*`)
	tagsRE         = regexp.MustCompile(`\[[^\]]*\]|【[^】]*】`)
)

func isCinemaVideo(n Node) bool {
	return n.Kind == "file" && (strings.HasPrefix(strings.ToLower(n.Mime), "video/") || videoExt.MatchString(n.Name))
}
func filmName(s string) (string, string) {
	year := ""
	for _, m := range yearRE.FindAllStringSubmatchIndex(s, -1) {
		if strings.Trim(s[:m[2]], " ._-([（") == "" {
			continue
		}
		year = s[m[2]:m[3]]
		s = s[:m[2]]
		break
	}
	s = releaseRE.ReplaceAllString(s, "")
	clean := strings.Trim(tagsRE.ReplaceAllString(s, " "), " ._-([{（【")
	if clean == "" {
		// A common release format is [group][title][episode][resolution].
		// If there is no text outside the tags, retain the last title tag.
		for _, tag := range tagsRE.FindAllString(s, -1) {
			candidate := strings.Trim(tag, " ._-[]【】")
			if candidate != "" && !releaseRE.MatchString(candidate) {
				clean = candidate
			}
		}
	}
	return strings.Join(strings.Fields(strings.NewReplacer(".", " ", "_", " ").Replace(clean)), " "), year
}
func seriesNumber(s string) int {
	if n, err := strconv.Atoi(s); err == nil {
		return n
	}
	total, digit := 0, 0
	for _, r := range s {
		switch r {
		case '十':
			total += max(1, digit) * 10
			digit = 0
		case '百':
			total += max(1, digit) * 100
			digit = 0
		default:
			n, ok := map[rune]int{'零': 0, '〇': 0, '一': 1, '两': 2, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9}[r]
			if !ok {
				return 0
			}
			digit = digit*10 + n
		}
	}
	return total + digit
}
func numericGroup(s string, groups []int) int {
	for i := 2; i < len(groups); i += 2 {
		if groups[i] >= 0 {
			return seriesNumber(s[groups[i]:groups[i+1]])
		}
	}
	return 0
}

// Keep a season's release year for catalogue matching, independently of
// the show key. A collection index (09) need not be its season number (5).
func seriesTitle(raw string, pack bool) (title, year string, season int, marked bool) {
	title, year = filmName(raw)
	clean := orderRE.ReplaceAllString(title, "")
	if pack {
		clean = packOrderRE.ReplaceAllString(clean, "")
	}
	if clean == "" {
		clean = title
	}
	if m := seasonRE.FindStringSubmatchIndex(clean); m != nil {
		return strings.TrimSpace(clean[:m[0]]), year, numericGroup(clean, m), true
	}
	if (pack || clean != title) && (!extraRE.MatchString(clean) || spinoffRE.MatchString(clean)) {
		if m := suffixSeasonRE.FindStringSubmatch(clean); m != nil && len([]rune(m[1])) >= 2 {
			return m[1], year, seriesNumber(m[2]), true
		}
	}
	return clean, year, 1, false
}

func cinemaEntry(n Node, folder cinemaFolder, parents map[string]Node) cinemaVideo {
	v := cinemaVideo{Node: n, Folder: folder.ID, Season: 1, WebDAV: folder.WebDAV}
	stem := strings.TrimSuffix(n.Name, path.Ext(n.Name))
	base := releaseRE.ReplaceAllString(stem, "")
	parent := parents[n.ParentID]
	pack := parent.ID != folder.ID && seasonPackRE.MatchString(parents[parent.ParentID].Name)
	if (seasonPackRE.MatchString(parent.Name) || pack) && strings.Contains(base, "大电影") {
		base = packOrderRE.ReplaceAllString(base, "")
	}
	match := episodeRE.FindStringSubmatchIndex(base)
	parentName, parentYear, s, marked := seriesTitle(parent.Name, pack)
	nestedSeason := marked && parentName == "" && parent.ID != folder.ID
	if nestedSeason {
		var showYear string
		parentName, showYear = filmName(parents[parent.ParentID].Name)
		if showYear != "" {
			parentYear = showYear
		}
	}
	explicit := match != nil
	if !explicit {
		match = numberRE.FindStringSubmatchIndex(base)
	}
	// A bare sequel number (Movie 2) is not a reliable episode marker.
	numbered := false
	if match != nil && !explicit {
		prefix := strings.TrimSpace(base[:match[2]])
		numbered = prefix == "" || strings.HasSuffix(prefix, "[") || strings.HasSuffix(prefix, "-") ||
			(len(base[match[2]:match[3]]) > 1 && base[match[2]] == '0')
	}
	v.Series = folder.Kind == "series" || (folder.Kind == "auto" && (marked || explicit || numbered))
	groupYear := ""
	if v.Series {
		v.Season = s
		if match != nil {
			if explicit {
				if match[2] >= 0 {
					v.Season = numericGroup(base, match[:4])
				}
				v.Episode = numericGroup(base, match[2:])
			} else {
				v.Episode = numericGroup(base, match)
			}
			base = base[:match[0]]
		}
		title, year, season, fileMarked := seriesTitle(base, pack)
		v.Title, v.Year = title, year
		if fileMarked && !(explicit && match[2] >= 0) {
			v.Season = season
		}
		if (v.Title == "" || match == nil && n.ParentID != folder.ID || marked || (pack && extraRE.MatchString(parentName))) && parentName != "" && n.ParentID != "root" {
			v.Title, v.Year = parentName, parentYear
		}
		if nestedSeason || !marked && !fileMarked && !pack {
			groupYear = v.Year
		}
	} else {
		v.Title, v.Year = filmName(stem)
		if pack || seasonPackRE.MatchString(parent.Name) {
			v.Title = packOrderRE.ReplaceAllString(v.Title, "")
		}
	}
	if v.Title == "" {
		v.Title = stem
	}
	v.Group = n.ID
	if v.Series {
		v.Group = tokenHash(jsonText([]any{folder.ID, normalizedTitle(v.Title), groupYear}))
	}
	return v
}

func cinemaFolders(tx *sql.Tx) ([]cinemaFolder, map[string]Node, error) {
	folders := []cinemaFolder{}
	rows, err := tx.Query(`SELECT f.node_id,f.kind,f.online,d.node_id IS NOT NULL FROM cinema_folders f LEFT JOIN cinema_webdav d ON d.node_id=f.node_id ORDER BY f.added,f.node_id`)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var f cinemaFolder
		if err = rows.Scan(&f.ID, &f.Kind, &f.Online, &f.WebDAV); err != nil {
			rows.Close()
			return nil, nil, err
		}
		folders = append(folders, f)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, nil, err
	}
	parents := map[string]Node{}
	rows, err = tx.Query(`SELECT id,parent_id,name,trashed FROM nodes WHERE kind='folder'`)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var n Node
		if err = rows.Scan(&n.ID, &n.ParentID, &n.Name, &n.Trashed); err != nil {
			return nil, nil, err
		}
		parents[n.ID] = n
	}
	if err = rows.Err(); err != nil {
		return nil, nil, err
	}
	for i, f := range folders {
		folders[i].Path = nodePath(parents, f.ID)
		active, e := localNodeActive(tx, f.ID)
		if e != nil {
			return nil, nil, e
		}
		folders[i].Inactive = !active
	}
	return folders, parents, nil
}

func (a *App) cinemaAdd(w http.ResponseWriter, r *http.Request) error {
	id := r.PathValue("id")
	var v struct {
		Kind   string    `json:"kind"`
		Online bool      `json:"online"`
		WebDAV *davInput `json:"webdav"`
	}
	if err := decode(r, &v); err != nil {
		return err
	}
	if v.Kind != "auto" && v.Kind != "movies" && v.Kind != "series" {
		return fail(400, "请选择影视类型")
	}
	tx, err := a.Store.DB.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	folders, parents, err := cinemaFolders(tx)
	if err != nil {
		return err
	}
	active, err := localNodeActive(tx, id)
	if err != nil {
		return err
	}
	if _, ok := parents[id]; !active || !ok {
		return fail(409, "请重新选择资源库中的有效文件夹")
	}
	for _, f := range folders {
		if f.ID != id && !f.Inactive && (underFolder(parents, id, f.ID) || underFolder(parents, f.ID, id)) {
			return fail(409, "该目录与已添加的目录重叠："+f.Path)
		}
	}
	_, err = tx.Exec(`INSERT INTO cinema_folders(node_id,kind,online,added) VALUES(?,?,?,?) ON CONFLICT(node_id) DO UPDATE SET kind=excluded.kind,online=excluded.online`, id, v.Kind, v.Online, now())
	if err != nil {
		return err
	}
	if v.WebDAV != nil {
		if err = a.saveDAV(tx, id, *v.WebDAV); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	a.Store.Event("cinema", id)
	a.notify()
	writeJSON(w, 200, map[string]string{"id": id})
	return nil
}
func (a *App) cinemaRemove(w http.ResponseWriter, r *http.Request) error {
	if _, err := a.Store.DB.Exec(`DELETE FROM cinema_folders WHERE node_id=?`, r.PathValue("id")); err != nil {
		return err
	}
	a.Store.Event("cinema", r.PathValue("id"))
	a.notify()
	writeJSON(w, 200, map[string]bool{"ok": true})
	return nil
}

// The nearest configured parent wins if a move causes two libraries to overlap.
// Walk all the way to root to reject deleted ancestors, cycles and orphan nodes.
func cinemaOwner(id string, folders map[string]cinemaFolder, parents map[string]Node) (cinemaFolder, bool) {
	var owner cinemaFolder
	for i := 0; i <= len(parents); i++ {
		n, ok := parents[id]
		if !ok || n.Trashed {
			break
		}
		if owner.ID == "" {
			owner = folders[id]
		}
		if id == "root" {
			return owner, owner.ID != ""
		}
		id = n.ParentID
	}
	return cinemaFolder{}, false
}

func (a *App) cinemaList(w http.ResponseWriter, r *http.Request) error {
	lib, err := a.cinemaLibrary(r.Context())
	if err == nil {
		writeJSON(w, 200, lib)
	}
	return err
}

type cinemaLibrary struct {
	AccountID string               `json:"account_id"`
	Folders   []cinemaFolder       `json:"folders"`
	Items     []cinemaVideo        `json:"items"`
	Metadata  map[string]*filmInfo `json:"metadata"`
}

func (a *App) cinemaLibrary(ctx context.Context) (cinemaLibrary, error) {
	tx, err := a.Store.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return cinemaLibrary{}, err
	}
	defer tx.Rollback()
	account := a.activeFromTx(tx)
	folders, parents, err := cinemaFolders(tx)
	if err != nil {
		return cinemaLibrary{}, err
	}
	owners := map[string]cinemaFolder{}
	for _, f := range folders {
		if !f.Inactive {
			owners[f.ID] = f
		}
	}
	items := []cinemaVideo{}
	metadata := make(map[string]*filmInfo)
	if len(owners) > 0 {
		operations, e := nodeJobs(tx, account)
		if e != nil {
			return cinemaLibrary{}, e
		}
		cache, e := readFilmCache(tx)
		if e != nil {
			return cinemaLibrary{}, e
		}
		// UNION also de-duplicates roots after folder moves. No remote listing or
		// signed thumbnail/playback links are needed to build the catalogue.
		rows, e := tx.QueryContext(ctx, `WITH RECURSIVE dirs(id) AS (
 SELECT node_id FROM cinema_folders UNION SELECT n.id FROM nodes n JOIN dirs d ON n.parent_id=d.id WHERE n.kind='folder' AND n.trashed=0)
 SELECT n.id,n.parent_id,n.name,n.kind,n.size,n.mime,n.favorite,n.created,n.modified,n.position,n.duration,n.watched,n.played_at,
 COALESCE(b.state,'unbound'),COALESCE(b.remote_id,'')
 FROM dirs d JOIN nodes n ON n.parent_id=d.id LEFT JOIN bindings b ON b.node_id=n.id AND b.account_id=?
 WHERE n.trashed=0 AND n.kind='file' ORDER BY n.created DESC,n.id`, account)
		if e != nil {
			return cinemaLibrary{}, e
		}
		for rows.Next() {
			var n Node
			if err = rows.Scan(&n.ID, &n.ParentID, &n.Name, &n.Kind, &n.Size, &n.Mime, &n.Favorite, &n.Created, &n.Modified, &n.Position, &n.Duration, &n.Watched, &n.PlayedAt, &n.State, &n.RemoteID); err != nil {
				rows.Close()
				return cinemaLibrary{}, err
			}
			if !isCinemaVideo(n) {
				continue
			}
			folder, ok := cinemaOwner(n.ParentID, owners, parents)
			if !ok {
				continue
			}
			if op, ok := operations[n.ID]; ok {
				n.Transfer = &op.FileTransfer
			}
			n.ParentPath = nodePath(parents, n.ParentID)
			v := cinemaEntry(n, folder, parents)
			v.Matched = true
			if folder.Online {
				v.LookupKey = v.lookup()
				hit, ok := cache[v.LookupKey]
				if !ok && v.Series && v.Season > 1 {
					legacy := cache[v.showLookup()]
					if legacy.isShowChoice() {
						hit, ok = legacy, true
					}
				}
				if ok {
					if hit.Info != nil {
						metadata[v.LookupKey] = hit.Info
					}
					v.Matched = hit.valid() && (hit.Info != nil || hit.Reason != "")
					v.MatchReason = hit.Reason
					if hit.Info != nil && hit.Info.Poster == "" {
						v.MatchReason = "已匹配片名，资料源未提供海报"
					}
				} else {
					v.Matched = false
				}
			}
			items = append(items, v)
		}
		rows.Close()
		if err = rows.Err(); err != nil {
			return cinemaLibrary{}, err
		}
	}
	if err = tx.Commit(); err != nil {
		return cinemaLibrary{}, err
	}
	return cinemaLibrary{account, folders, items, metadata}, nil
}

func (a *App) cinemaItem(ctx context.Context, id string) (cinemaVideo, cinemaFolder, error) {
	tx, e := a.Store.DB.BeginTx(ctx, nil)
	if e != nil {
		return cinemaVideo{}, cinemaFolder{}, e
	}
	defer tx.Rollback()
	var f cinemaFolder
	n, e := nodeScan(tx.QueryRow(`SELECT `+nodeCols+` FROM nodes n LEFT JOIN bindings b ON b.node_id=n.id AND b.account_id=? WHERE n.id=?`, a.activeFromTx(tx), id))
	if e != nil {
		return cinemaVideo{}, f, e
	}
	if n.Trashed || !isCinemaVideo(n) {
		return cinemaVideo{}, f, fail(404, "影片已移出影视库")
	}
	parents := map[string]Node{}
	owners := map[string]cinemaFolder{}
	rows, e := tx.Query(`WITH RECURSIVE ancestors(id) AS (SELECT ? UNION SELECT n.parent_id FROM nodes n JOIN ancestors a ON n.id=a.id)
 SELECT n.id,n.parent_id,n.name,n.trashed,COALESCE(f.kind,''),COALESCE(f.online,0),d.node_id IS NOT NULL
 FROM ancestors a JOIN nodes n ON n.id=a.id LEFT JOIN cinema_folders f ON f.node_id=n.id LEFT JOIN cinema_webdav d ON d.node_id=f.node_id WHERE n.kind='folder'`, n.ParentID)
	if e != nil {
		return cinemaVideo{}, f, e
	}
	defer rows.Close()
	for rows.Next() {
		var p Node
		var owner cinemaFolder
		if e = rows.Scan(&p.ID, &p.ParentID, &p.Name, &p.Trashed, &owner.Kind, &owner.Online, &owner.WebDAV); e != nil {
			return cinemaVideo{}, f, e
		}
		parents[p.ID] = p
		if owner.Kind != "" {
			owner.ID = p.ID
			owners[p.ID] = owner
		}
	}
	if e = rows.Err(); e != nil {
		return cinemaVideo{}, f, e
	}
	f, ok := cinemaOwner(n.ParentID, owners, parents)
	if !ok {
		return cinemaVideo{}, f, fail(404, "影片已移出影视库")
	}
	v := cinemaEntry(n, f, parents)
	if f.WebDAV {
		v.relative = []string{n.Name}
		for id := n.ParentID; id != f.ID; id = parents[id].ParentID {
			v.relative = append(v.relative, parents[id].Name)
		}
		slices.Reverse(v.relative)
	}
	return v, f, nil
}

func (a *App) cinemaHistory(w http.ResponseWriter, r *http.Request) error {
	var input struct {
		Action string `json:"action"`
	}
	if err := decode(r, &input); err != nil {
		return err
	}
	v, _, err := a.cinemaItem(r.Context(), r.PathValue("id"))
	if err != nil {
		return err
	}
	var query string
	switch input.Action {
	case "watched":
		query = `UPDATE nodes SET watched=1,position=0 WHERE id=? AND trashed=0`
	case "reset":
		query = `UPDATE nodes SET watched=0,position=0,played_at=0 WHERE id=? AND trashed=0`
	default:
		return fail(400, "未知操作")
	}
	if _, err = a.Store.DB.Exec(query, v.ID); err != nil {
		return err
	}
	a.Store.Event("history", v.ID)
	writeJSON(w, 200, map[string]bool{"ok": true})
	return nil
}

func normalizedTitle(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, s)
}
