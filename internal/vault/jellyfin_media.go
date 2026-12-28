package vault

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"time"
)

func (a *App) jfMedia(w http.ResponseWriter, r *http.Request, s jfSession, scope, node string) error {
	v, folder, err := a.cinemaItem(r.Context(), node)
	if err != nil {
		return err
	}
	if s.account == "" || s.account != a.active() {
		return fail(409, "账号已切换")
	}
	if scope == "stream" {
		r.SetPathValue("id", node)
		r.URL.RawQuery = url.Values{"account": {s.account}, "proxy": {"1"}}.Encode()
		return a.content(w, r)
	}
	r.URL.RawQuery = ""
	if folder.Online {
		if b, ct := a.jfArtwork(r.Context(), v, scope == "video-image" && v.Series); ct != "" {
			if a.active() != s.account {
				return fail(409, "账号已切换")
			}
			serveCachedImage(w, r, b, ct, "private, max-age=21600")
			return nil
		}
	}
	return a.nodeThumbnail(w, r, s.account, v.Node)
}

func (a *App) jfArtwork(ctx context.Context, v cinemaVideo, episode bool) ([]byte, string) {
	// Don't queue cache hits behind a manual search or another poster fetch.
	cached, err := a.cachedVideo(ctx, v)
	if err != nil {
		return nil, ""
	}
	known := cached.valid() && (cached.Info != nil || cached.Reason != "")
	if known && (cached.Info == nil || !episode && cached.Info.Poster == "") {
		return nil, ""
	}
	// Keep the online poster first, but bound the combined lookup and download
	// time when a previous thumbnail can be shown without contacting PikPak.
	if stat, err := os.Stat(a.coverFile(v.Node)); err == nil && usableCover(stat) {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 1500*time.Millisecond)
		defer cancel()
	}
	if episode {
		if v.Episode == 0 || cached.Info == nil {
			return nil, ""
		}
		// Detail calls have already warmed the season. A cold home row
		// should never queue an entire season lookup for a single thumbnail.
		items, _ := a.catalog.cachedEpisodes(episodeKey(cached.Info, v.Season))
		return a.jfPoster(ctx, items[v.Episode].Still)
	}
	if known {
		return a.jfPoster(ctx, cached.Info.Poster)
	}
	var result matchResult
	if a.matchVideo(ctx, v, matchInput{}, &result) != nil || result.Metadata == nil {
		return nil, ""
	}
	return a.jfPoster(ctx, result.Metadata.Poster)
}
func (a *App) jfPoster(ctx context.Context, raw string) ([]byte, string) {
	if safePoster(raw) == "" {
		return nil, ""
	}
	id := tokenHash("poster:" + raw)
	file := filepath.Join(a.Store.Dir, "cover-cache", id+".img")
	if b, ct := readCover(file); ct != "" {
		return b, ct
	}
	unlock, err := a.thumbs.locks.acquire(ctx, file)
	if err != nil {
		return nil, ""
	}
	defer unlock()
	if b, ct := readCover(file); ct != "" {
		return b, ct
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	res, e := a.fetchMedia(ctx, "GET", raw, "")
	if e != nil {
		return nil, ""
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, ""
	}
	b, e := io.ReadAll(io.LimitReader(res.Body, (5<<20)+1))
	if e != nil || len(b) > 5<<20 || imageType(b) == "" {
		return nil, ""
	}
	a.thumbs.save(file, b)
	return b, imageType(b)
}
func (a *App) jfMark(w http.ResponseWriter, r *http.Request, x *jfItem, favorite bool, account string) error {
	if x == nil || x.kind == "CollectionFolder" {
		return fail(404, "影片不存在")
	}
	value := r.Method == "POST"
	tx, err := a.Store.DB.BeginTx(r.Context(), nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if a.activeFromTx(tx) != account {
		return fail(409, "账号已变化")
	}
	for i, v := range x.videos {
		if favorite {
			x.videos[i].Favorite = value
			_, err = tx.Exec(`UPDATE nodes SET favorite=? WHERE id=? AND trashed=0`, value, v.ID)
		} else {
			x.videos[i].Watched = value
			x.videos[i].Position = 0
			if !value {
				x.played = 0
			}
			_, err = tx.Exec(`UPDATE nodes SET watched=?,position=0,played_at=CASE WHEN ? THEN played_at ELSE 0 END WHERE id=? AND trashed=0`, value, value, v.ID)
		}
		if err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	a.Store.Event("history", x.videos[0].ID)
	writeJSON(w, 200, x.userData())
	return nil
}
func (a *App) jfProgress(w http.ResponseWriter, r *http.Request, s jfSession, route string) error {
	var in struct {
		ItemID        string
		PositionTicks *int64
		Failed        bool
		Item          struct{ RunTimeTicks int64 }
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&in) != nil {
		return fail(400, "无效的播放记录")
	}
	id := jfClean(in.ItemID)
	if len(id) != 32 {
		return fail(400, "无效的影片 ID")
	}
	v, _, err := a.cinemaItem(r.Context(), id)
	if err != nil {
		lib, e := a.cinemaLibrary(r.Context())
		if e != nil {
			return e
		}
		for _, candidate := range lib.Items {
			if jfVideoID(candidate.ID) == id {
				v = candidate
				err = nil
				break
			}
		}
		if err != nil {
			return err
		}
	}
	if s.account != a.active() {
		return fail(409, "账号已切换")
	}
	t := now()
	if route == "sessions/playing" {
		_, err = a.Store.DB.Exec(`UPDATE nodes SET played_at=?,opened=? WHERE id=? AND trashed=0`, t, t, v.ID)
	} else if !in.Failed && in.PositionTicks != nil {
		pos := float64(*in.PositionTicks) / jfTicks
		duration := float64(in.Item.RunTimeTicks) / jfTicks
		if duration == 0 {
			duration = v.Duration
		}
		if pos < 0 || pos > 1e8 || duration < 0 || duration > 1e8 {
			return fail(400, "无效的播放时间")
		}
		if duration > 0 {
			pos = min(pos, duration)
		}
		ended := route == "sessions/playing/stopped" && duration > 0 && pos >= duration*0.95
		if pos > 0 {
			if ended {
				pos = 0
			}
			_, err = a.Store.DB.Exec(`UPDATE nodes SET played_at=?,opened=?,position=?,duration=?,watched=? WHERE id=? AND trashed=0`, t, t, pos, duration, ended, v.ID)
		}
	}
	if err != nil {
		return err
	}
	if route != "sessions/playing/progress" {
		a.Store.Event("history", v.ID)
	}
	w.WriteHeader(204)
	return nil
}
func (a *App) jfSync(w http.ResponseWriter, r *http.Request, x *jfItem, account string) error {
	if !x.playable() {
		return fail(400, "只能同步单集或电影")
	}
	var in struct {
		PlaybackPositionTicks *int64
		Played, IsFavorite    *bool
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384)).Decode(&in) != nil {
		return fail(400, "无效的播放记录")
	}
	v := &x.videos[0]
	if in.IsFavorite != nil {
		v.Favorite = *in.IsFavorite
	}
	if in.Played != nil {
		v.Watched = *in.Played
	}
	if in.PlaybackPositionTicks != nil {
		v.Position = float64(*in.PlaybackPositionTicks) / jfTicks
		if v.Position < 0 || v.Position > 1e8 {
			return fail(400, "无效的播放时间")
		}
		if v.Duration > 0 {
			v.Position = min(v.Position, v.Duration)
		}
		if v.Position > 0 {
			x.played = now()
		}
	}
	if v.Watched {
		v.Position = 0
	}
	if in.Played != nil && !v.Watched && v.Position == 0 {
		x.played = 0
	}
	res, err := a.Store.DB.Exec(`UPDATE nodes SET position=?,watched=?,favorite=?,played_at=? WHERE id=? AND trashed=0 AND (SELECT value FROM settings WHERE key='active_account')=?`, v.Position, v.Watched, v.Favorite, x.played, v.ID, account)
	if err != nil {
		return err
	}
	if rows, _ := res.RowsAffected(); rows != 1 {
		return fail(409, "账号或影片已变化")
	}
	a.Store.Event("history", v.ID)
	writeJSON(w, 200, x.userData())
	return nil
}
