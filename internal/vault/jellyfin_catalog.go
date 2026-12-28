package vault

import (
	"fmt"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"
)

type jfCatalog struct {
	session  jfSession
	byID     map[string]*jfItem
	items    []*jfItem
	metadata map[string]*filmInfo
}
type jfItem struct {
	id, kind, name, parent, root, series, season, collection string
	number                                                   int
	videos                                                   []cinemaVideo
	created, played                                          int64
	episode                                                  episodeInfo
}

func (x *jfItem) playable() bool { return x.kind == "Episode" || x.kind == "Movie" }
func (x *jfItem) add(v cinemaVideo) {
	x.videos = append(x.videos, v)
	x.created = max(x.created, v.Created)
	x.played = max(x.played, v.PlayedAt)
}

// Pick the latest unfinished episode first. A completed episode only
// advances forward, even when earlier episodes were skipped.
func (x *jfItem) nextUp(specific, resumable bool) *cinemaVideo {
	last, unfinished, firstWatched := -1, -1, -1
	for i, v := range x.videos {
		if v.PlayedAt > 0 && (last < 0 || v.PlayedAt > x.videos[last].PlayedAt) {
			last = i
		}
		if !v.Watched && v.Position > 0 && (unfinished < 0 || v.PlayedAt > x.videos[unfinished].PlayedAt) {
			unfinished = i
		}
		if firstWatched < 0 && v.Watched {
			firstWatched = i
		}
	}
	if unfinished >= 0 {
		if resumable {
			return &x.videos[unfinished]
		}
		return nil
	}
	if last < 0 {
		last = firstWatched
	}
	if last < 0 && !specific {
		return nil
	}
	if last >= 0 && !x.videos[last].Watched {
		if specific {
			return &x.videos[last]
		}
		return nil
	}
	for i := last + 1; i < len(x.videos); i++ {
		if !x.videos[i].Watched {
			return &x.videos[i]
		}
	}
	return nil
}
func episodeBefore(a, b cinemaVideo) bool {
	if a.Season != b.Season {
		return a.Season < b.Season
	}
	if a.Episode != b.Episode {
		return a.Episode < b.Episode
	}
	if a.Name != b.Name {
		return a.Name < b.Name
	}
	return a.ID < b.ID
}
func newJFCatalog(lib cinemaLibrary, s jfSession) *jfCatalog {
	c := &jfCatalog{s, map[string]*jfItem{}, nil, lib.Metadata}
	put := func(x *jfItem) *jfItem {
		if existing := c.byID[x.id]; existing != nil {
			return existing
		}
		c.items = append(c.items, x)
		c.byID[x.id] = x
		return x
	}
	for _, f := range lib.Folders {
		if f.Inactive {
			continue
		}
		put(&jfItem{id: jfID("library", f.ID), kind: "CollectionFolder", name: path.Base(f.Path), collection: map[string]string{"movies": "movies", "series": "tvshows"}[f.Kind]})
	}
	for _, v := range lib.Items {
		root := jfID("library", v.Folder)
		if c.byID[root] == nil {
			continue
		}
		c.byID[root].add(v)
		title := v.Title
		if info := lib.Metadata[v.LookupKey]; info != nil {
			title = info.Name
		}
		x := &jfItem{id: jfVideoID(v.ID), kind: "Movie", parent: root, root: root, name: title}
		if v.Series {
			series := jfID("show", v.Group)
			season := jfID("season", v.Group+"/"+strconv.Itoa(v.Season))
			put(&jfItem{id: series, kind: "Series", parent: root, root: root, name: title}).add(v)
			put(&jfItem{id: season, kind: "Season", parent: series, root: root, series: series, name: fmt.Sprintf("第 %d 季", v.Season), number: v.Season}).add(v)
			x.kind, x.parent, x.series, x.season, x.number = "Episode", season, series, season, v.Episode
			x.name = strings.TrimSuffix(v.Name, path.Ext(v.Name))
		}
		put(x).add(v)
	}
	for _, x := range c.items {
		if x.kind == "Series" || x.kind == "Season" {
			sort.Slice(x.videos, func(i, j int) bool { return episodeBefore(x.videos[i], x.videos[j]) })
			if x.kind == "Series" && x.videos[0].Season != x.videos[len(x.videos)-1].Season {
				x.name = x.videos[0].Title
				if first := lib.Metadata[x.videos[0].LookupKey]; first != nil && x.videos[0].Season == 1 {
					x.name = first.Name
				}
			}
		}
	}
	return c
}
func jfTime(t int64) string { return time.Unix(t, 0).UTC().Format(time.RFC3339) }
func (x *jfItem) userData() jfObject {
	count := 0
	favorite := false
	for _, v := range x.videos {
		if !v.Watched {
			count++
		}
		favorite = favorite || v.Favorite
	}
	watched := count == 0 && len(x.videos) > 0
	d := jfObject{"Key": x.id, "ItemId": x.id, "Played": watched, "IsFavorite": favorite, "PlayCount": 0, "PlaybackPositionTicks": 0, "UnplayedItemCount": count}
	if x.played > 0 {
		d["LastPlayedDate"] = jfTime(x.played)
	}
	if watched {
		d["PlayCount"] = 1
		d["PlayedPercentage"] = 100
	}
	if x.playable() {
		v := x.videos[0]
		if !watched {
			d["PlaybackPositionTicks"] = int64(v.Position * jfTicks)
			if v.Duration > 0 {
				d["PlayedPercentage"] = min(100, v.Position*100/v.Duration)
			}
		}
	} else if len(x.videos) > 0 {
		d["PlayedPercentage"] = float64(len(x.videos)-count) * 100 / float64(len(x.videos))
	}
	return d
}
func (x *jfItem) source(s jfSession) jfObject {
	v := x.videos[0]
	return jfObject{
		"Id": s.ticket("stream", x.id, v.ID), "Name": v.Name,
		"Container": strings.TrimPrefix(strings.ToLower(path.Ext(v.Name)), "."), "Size": v.Size,
		"Protocol": "File", "Type": "Default", "IsRemote": true,
		"ReadAtNativeFramerate": false, "IgnoreDts": false, "IgnoreIndex": false, "GenPtsInput": false,
		"SupportsTranscoding": false, "SupportsDirectStream": true, "SupportsDirectPlay": true,
		"IsInfiniteStream": false, "RequiresOpening": false, "RequiresClosing": false, "RequiresLooping": false,
		"SupportsProbing": false, "TranscodingSubProtocol": "http", "HasSegments": false, "MediaStreams": []any{},
	}
}
func (x *jfItem) imageTicket(c *jfCatalog) string {
	v := x.videos[0]
	// The Android cache can ignore the ticket's clock without keeping a
	// stale poster after a rematch, folder change or a new episode still.
	art := ""
	if f := c.metadata[v.LookupKey]; f != nil {
		art = f.Poster
	}
	revision := tokenHash(jsonText([]any{v.LookupKey, v.RemoteID, v.Modified, art, x.episode.Still}))[:16]
	return c.session.versionedTicket("image", x.id, v.ID, revision)
}

func (x *jfItem) dto(c *jfCatalog) jfObject {
	s := c.session
	d := jfObject{"Id": x.id, "ServerId": s.server, "Name": x.name, "SortName": x.name, "Type": x.kind, "IsFolder": !x.playable(), "UserData": x.userData(), "LocationType": "Remote", "Genres": []string{}, "People": []any{}}
	if x.collection != "" {
		d["CollectionType"] = x.collection
	}
	if x.parent != "" {
		d["ParentId"] = x.parent
	}
	if x.created > 0 {
		d["DateCreated"] = jfTime(x.created)
	}
	if len(x.videos) == 0 {
		return d
	}
	v := x.videos[0]
	tag := x.imageTicket(c)
	d["ImageTags"] = jfObject{"Primary": tag}
	d["BackdropImageTags"] = []string{tag}
	if x.kind == "CollectionFolder" {
		return d
	}
	year := v.Year
	if x.kind == "Episode" {
		ep := x.episode
		d["Overview"] = ep.Summary
		var links []jfObject
		if ep.AnimeID > 0 {
			links = append(links, jfObject{"Name": "番组百科", "Url": "https://www.anibk.com/bk/" + strconv.Itoa(ep.AnimeID)})
		}
		if ep.WikiPage > 0 {
			links = append(links, jfObject{
				"Name": "中文维基百科贡献者（CC BY-SA 4.0，分集资料摘录）",
				"Url":  "https://zh.wikipedia.org/?curid=" + strconv.Itoa(ep.WikiPage),
			})
		}
		if len(links) > 0 {
			d["ExternalUrls"] = links
		}
		if ep.Original != "" {
			d["OriginalTitle"] = ep.Original
		}
		if t, e := time.Parse(time.DateOnly, ep.Date); e == nil {
			d["PremiereDate"] = t.Format(time.RFC3339)
			year = ep.Date[:4]
		}
	} else if film := c.metadata[v.LookupKey]; film != nil {
		d["Overview"] = film.Summary
		d["OriginalTitle"] = film.Original
		if film.Score > 0 {
			d["CommunityRating"] = film.Score
		}
		if t, e := time.Parse("2006-01-02", film.Date); e == nil {
			d["PremiereDate"] = t.Format(time.RFC3339)
			year = film.Date[:4]
		}
	}
	if y, e := strconv.Atoi(year); e == nil {
		d["ProductionYear"] = y
	}
	if x.series != "" {
		show := c.byID[x.series]
		d["SeriesName"] = show.name
		d["SeriesId"] = show.id
		d["SeriesPrimaryImageTag"] = show.imageTicket(c)
		d["IndexNumber"] = x.number
	}
	if x.season != "" {
		d["SeasonId"] = x.season
		d["SeasonName"] = c.byID[x.season].name
		d["ParentIndexNumber"] = v.Season
	}
	if x.playable() {
		if !(v.WebDAV && v.Size > 0) && (v.Transfer != nil || v.RemoteID == "" || v.State != "present" && v.State != "drift" && v.State != "unknown") {
			d["PlayAccess"] = "None"
			d["LocationType"] = "Virtual"
		}
		d["MediaType"] = "Video"
		d["RunTimeTicks"] = int64(v.Duration * jfTicks)
		if v.Duration <= 0 && x.episode.Duration > 0 {
			d["RunTimeTicks"] = int64(x.episode.Duration) * jfTicks
		}
		d["MediaSources"] = []jfObject{x.source(s)}
	} else {
		d["RecursiveItemCount"] = len(x.videos)
		d["ChildCount"] = len(x.videos)
		if x.kind == "Series" {
			seasons := map[int]bool{}
			for _, v := range x.videos {
				seasons[v.Season] = true
			}
			d["ChildCount"] = len(seasons)
		}
	}
	return d
}
func jfPage(items []jfObject, total, start int) jfObject {
	return jfObject{"Items": items, "TotalRecordCount": total, "StartIndex": start}
}
func jfValues(values []string) map[string]bool {
	set := map[string]bool{}
	for _, value := range values {
		for _, s := range strings.Split(strings.ToLower(value), ",") {
			if s != "" {
				set[strings.TrimSpace(s)] = true
			}
		}
	}
	return set
}
func (c *jfCatalog) list(w http.ResponseWriter, route string, p []string, q url.Values, enrich func([]*jfItem, bool)) error {
	parent := jfClean(q.Get("parentid"))
	series := jfClean(q.Get("seriesid"))
	season := jfClean(q.Get("seasonid"))
	types, filters := jfValues(q["includeitemtypes"]), jfValues(q["filters"])
	if route == "items/suggestions" {
		types = jfValues(q["type"])
	}
	term := normalizedTitle(q.Get("searchterm"))
	recursive := q.Get("recursive") == "true" || term != ""
	if len(p) == 3 && p[0] == "shows" {
		series = jfClean(p[1])
		route = "shows/" + p[2]
	}
	switch route {
	case "userviews", "items", "items/latest", "items/suggestions", "useritems/resume", "shows/nextup", "shows/seasons", "shows/episodes":
	default:
		return fail(404, "此接口暂不支持")
	}
	matches := []*jfItem{}
	for _, x := range c.items {
		if parent != "" && x.parent != parent && x.root != parent && x.series != parent {
			continue
		}
		if len(types) > 0 && !types[strings.ToLower(x.kind)] {
			continue
		}
		if term != "" && !strings.Contains(normalizedTitle(x.name), term) {
			if len(x.videos) == 0 {
				continue
			}
			v := x.videos[0]
			info := c.metadata[v.LookupKey]
			if !strings.Contains(normalizedTitle(v.Title), term) && (info == nil || !strings.Contains(normalizedTitle(info.Original), term)) {
				continue
			}
		}
		if (filters["isfavorite"] || q.Get("isfavorite") == "true") && x.userData()["IsFavorite"] != true {
			continue
		}
		if (filters["isplayed"] || q.Get("isplayed") == "true") && x.userData()["Played"] != true {
			continue
		}
		if (filters["isunplayed"] || q.Get("isplayed") == "false") && x.userData()["Played"] == true {
			continue
		}
		switch route {
		case "userviews":
			if x.kind != "CollectionFolder" {
				continue
			}
		case "shows/seasons":
			if x.kind != "Season" || x.series != series {
				continue
			}
		case "shows/episodes":
			if x.kind != "Episode" || x.series != series || season != "" && x.season != season {
				continue
			}
		case "useritems/resume":
			if !x.playable() || x.videos[0].Position <= 0 || x.videos[0].Watched {
				continue
			}
		case "shows/nextup":
			if x.kind != "Series" || series != "" && x.id != series {
				continue
			}
			if v := x.nextUp(series != "", q.Get("enableresumable") != "false"); v != nil {
				matches = append(matches, c.byID[jfVideoID(v.ID)])
			}
			continue
		case "items/latest", "items/suggestions":
			if x.kind != "Movie" && x.kind != "Series" && !(x.kind == "Episode" && types["episode"]) {
				continue
			}
		case "items":
			if !recursive && x.parent != parent || recursive && x.kind == "CollectionFolder" {
				continue
			}
		}
		matches = append(matches, x)
	}
	sortBy := strings.ToLower(strings.Split(q.Get("sortby"), ",")[0])
	desc := strings.HasPrefix(strings.ToLower(q.Get("sortorder")), "descending")
	sort.SliceStable(matches, func(i, j int) bool {
		a, b := matches[i], matches[j]
		switch route {
		case "useritems/resume":
			return a.played > b.played
		case "shows/nextup":
			return c.byID[a.series].played > c.byID[b.series].played
		case "items/latest", "items/suggestions":
			return a.created > b.created
		case "shows/episodes", "shows/seasons":
			return episodeBefore(a.videos[0], b.videos[0])
		}
		if desc {
			a, b = b, a
		}
		switch sortBy {
		case "datecreated":
			return a.created < b.created
		case "dateplayed":
			return a.played < b.played
		case "premieredate", "productionyear":
			if len(a.videos) > 0 && len(b.videos) > 0 {
				return a.videos[0].Year < b.videos[0].Year
			}
		}
		return a.name < b.name
	})
	start, _ := strconv.Atoi(q.Get("startindex"))
	limit, _ := strconv.Atoi(q.Get("limit"))
	if id := jfClean(q.Get("startitemid")); id != "" {
		for i, x := range matches {
			if x.id == id {
				start = i
				break
			}
		}
	}
	total := len(matches)
	start = max(0, min(total, start))
	end := total
	if limit > 0 && limit < end-start {
		end = start + limit
	}
	out := make([]jfObject, 0, end-start)
	enrich(matches[start:end], route == "shows/episodes" || route == "items" && c.byID[parent] != nil && c.byID[parent].kind == "Season")
	for _, x := range matches[start:end] {
		out = append(out, x.dto(c))
	}
	if route == "items/latest" {
		writeJSON(w, 200, out)
	} else {
		writeJSON(w, 200, jfPage(out, total, start))
	}
	return nil
}
