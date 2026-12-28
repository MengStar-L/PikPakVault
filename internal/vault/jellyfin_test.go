package vault

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"pikpakvault/internal/pikpak"
)

func TestJellyfinFindroid(t *testing.T) {
	a, call, _ := newCinemaTest(t)
	call("PUT", "cinema/folders/library", map[string]any{"kind": "auto", "online": false}, 200)
	if err := a.Store.Set("password", passwordHash("local-test-password")); err != nil {
		t.Fatal(err)
	}
	h := a.Handler(nil)
	token := ""
	do := func(method, path string, body any, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, "/jellyfin/"+path, strings.NewReader(jsonText(body)))
		if token != "" {
			req.Header.Set("Authorization", `MediaBrowser Client="Findroid", Device="Test", Token="`+token+`"`)
		}
		if strings.HasPrefix(path, "Videos/") {
			req.Header.Set("Range", "bytes=1-2")
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s got %d %s", method, path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	if !strings.Contains(do("GET", "System/Info/Public", nil, 200), "PikPak Vault") {
		t.Fatal("missing product")
	}
	do("GET", "Items", nil, 401)
	do("POST", "Users/AuthenticateByName", jfObject{"Username": "vault", "Pw": "wrong"}, 401)
	var auth struct{ AccessToken string }
	body := do("POST", "Users/AuthenticateByName", jfObject{"Username": "vault", "Pw": "local-test-password"}, 200)
	if json.Unmarshal([]byte(body), &auth) != nil || auth.AccessToken == "" {
		t.Fatal("login")
	}
	token = auth.AccessToken
	if !strings.Contains(do("GET", "Users/Me", nil, 200), "EnableNextEpisodeAutoPlay") {
		t.Fatal("missing preferences")
	}
	type entry struct {
		ID, Name, Type, SeasonID, SeriesID string
		LocationType                       string
		ImageTags                          map[string]string
		UserData                           struct {
			PlaybackPositionTicks int64
			Played                bool
		}
	}
	list := func(path string, count int) []entry {
		t.Helper()
		var page struct {
			Items            []entry
			TotalRecordCount int
		}
		response := do("GET", path, nil, 200)
		if json.Unmarshal([]byte(response), &page) != nil || len(page.Items) != count || page.TotalRecordCount < count {
			t.Fatalf("%s expected %d: %s", path, count, response)
		}
		return page.Items
	}
	root := list("UserViews", 1)[0]
	if root.Type != "CollectionFolder" || list("Items", 1)[0].ID != root.ID {
		t.Fatal("folders")
	}
	list("Items?parentId="+root.ID, 2)
	show := list("Items?recursive=true&IncludeItemTypes=Series&searchTerm=晨光", 1)[0]
	season := list("Shows/"+show.ID+"/Seasons", 1)[0]
	episodes := list("Shows/"+show.ID+"/Episodes?seasonId="+season.ID, 2)
	ep := episodes[0]
	if ep.SeasonID != season.ID || ep.SeriesID != show.ID || ep.ID != jfID("video", "one") {
		t.Fatal("incorrect episode")
	}
	do("GET", "Items/"+jfID("video", "other"), nil, 404)
	do("POST", "UserFavoriteItems/"+ep.ID, nil, 200)
	list("Items?recursive=true&includeItemTypes=Episode&filters=IsFavorite", 1)
	do("DELETE", "UserFavoriteItems/"+ep.ID, nil, 200)
	list("Items?recursive=true&includeItemTypes=Episode&filters=IsFavorite", 0)
	payload := jfObject{"ItemId": ep.ID, "PositionTicks": 34 * jfTicks, "Item": jfObject{"RunTimeTicks": 100 * jfTicks}}
	do("POST", "Sessions/Playing", payload, 204)
	do("POST", "Sessions/Playing/Progress", payload, 204)
	if list("UserItems/Resume", 1)[0].UserData.PlaybackPositionTicks != 34*jfTicks {
		t.Fatal("resume")
	}
	v, _ := a.Store.Node("one", "a")
	if v.Position != 34 || v.Duration != 100 || v.PlayedAt == 0 {
		t.Fatal("web history missing")
	}
	payload["PositionTicks"] = 98 * jfTicks
	payload["Failed"] = true
	do("POST", "Sessions/Playing/Stopped", payload, 204)
	list("UserItems/Resume", 1)
	delete(payload, "Failed")
	do("POST", "Sessions/Playing/Progress", payload, 204)
	list("UserItems/Resume", 0)
	// Auto-advance can send no stop for the finished item, or a stale one.
	payload["PositionTicks"] = 70 * jfTicks
	do("POST", "Sessions/Playing/Stopped", payload, 204)
	list("UserItems/Resume", 0)
	if list("Shows/NextUp?enableResumable=false", 1)[0].ID != episodes[1].ID {
		t.Fatal("next up")
	}
	do("POST", "UserItems/"+ep.ID+"/UserData", jfObject{"Played": false, "PlaybackPositionTicks": 96 * jfTicks}, 200)
	list("UserItems/Resume", 0)
	do("POST", "UserItems/"+episodes[1].ID+"/UserData", jfObject{"Played": false, "PlaybackPositionTicks": 9 * jfTicks, "IsFavorite": true}, 200)
	list("Shows/NextUp?enableResumable=false", 0)
	if list("UserItems/Resume", 1)[0].UserData.PlaybackPositionTicks != 9*jfTicks {
		t.Fatal("offline sync")
	}
	do("POST", "UserPlayedItems/"+show.ID, nil, 200)
	list("Shows/NextUp", 0)
	do("DELETE", "UserPlayedItems/"+show.ID, nil, 200)
	if err := a.Store.Bind("a", "one", "r", "present", "01.mkv", "", "https://cdn.example.test/cover"); err != nil {
		t.Fatal(err)
	}
	drive, err := a.client("a")
	if err != nil {
		t.Fatal(err)
	}
	drive.(*fakeDrive).files["r"] = pikpak.File{ID: "r", Kind: "drive#file", Size: 1 << 34, Phase: "PHASE_TYPE_COMPLETE", WebContentLink: "https://cdn.example.test/file"}
	a.MediaHTTP = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Fatal("credentials leaked")
		}
		if r.URL.Path == "/cover" {
			return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"image/png"}}, Body: io.NopCloser(strings.NewReader(string(fixtureImage("poster")))), Request: r}, nil
		}
		if r.Header.Get("Range") != "bytes=1-2" {
			t.Fatal("range")
		}
		return &http.Response{StatusCode: 206, Header: http.Header{"Content-Type": {"video/mp4"}, "Content-Range": {"bytes 1-2/10"}}, Body: io.NopCloser(strings.NewReader("ok")), Request: r}, nil
	})}
	var info struct{ MediaSources []struct{ ID string } }
	resp := do("POST", "Items/"+ep.ID+"/PlaybackInfo", nil, 200)
	if json.Unmarshal([]byte(resp), &info) != nil || len(info.MediaSources) != 1 || strings.Contains(resp, "cdn.example.test") || strings.Contains(resp, token) {
		t.Fatal("invalid playback response")
	}
	stream := "Videos/" + ep.ID + "/stream?static=true&mediaSourceId=" + url.QueryEscape(info.MediaSources[0].ID)
	art := "items/" + ep.ID + "/Images/Primary?tag=" + url.QueryEscape(ep.ImageTags["Primary"])
	saved := token
	token = ""
	local := "Videos/" + ep.ID + "/WebDAV?mediaSourceId=" + url.QueryEscape(info.MediaSources[0].ID)
	if !strings.Contains(do("GET", local, nil, 200), `"available":false`) {
		t.Fatal("unexpected local playback")
	}
	do("GET", local+"x", nil, 401)
	do("GET", strings.Replace(local, ep.ID, episodes[1].ID, 1), nil, 401)
	dav := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, password, ok := r.BasicAuth()
		if r.Method != "HEAD" || !ok || user != "reader" || password != "private-pass" || r.URL.Path != "/check/晨光/Season 02/01.mkv" {
			t.Error("invalid external check", r.Method, r.URL.Path)
		}
		w.Header().Set("Content-Length", "17179869184")
	}))
	defer dav.Close()
	call("PUT", "cinema/folders/library", jfObject{"kind": "auto", "webdav": davInput{Enabled: true, URL: dav.URL + "/check/", Direct: "http://192.168.1.20:8888/movies/", Username: "reader", Password: "private-pass"}}, 200)
	found := do("GET", local, nil, 200)
	if !strings.Contains(found, `"available":true`) || !strings.Contains(found, "192.168.1.20:8888/movies/") || !strings.Contains(found, "01.mkv") || strings.Contains(found, "private-pass") || strings.Contains(found, dav.URL) || strings.Contains(found, saved) {
		t.Fatal("invalid local playback response")
	}
	j, err := a.Store.NewJob("a", "teldrive_upload", "episode", JobData{NodeIDs: []string{"one"}})
	if err != nil {
		t.Fatal(err)
	}
	token = saved
	if item := list("Shows/"+show.ID+"/Episodes?seasonId="+season.ID, 2)[0]; item.ID != ep.ID || item.LocationType != "Remote" {
		t.Fatal("WebDAV episode disabled during transfer", item)
	}
	token = ""
	if !strings.Contains(do("GET", local, nil, 200), `"available":true`) {
		t.Fatal("WebDAV episode missing during transfer")
	}
	do("GET", stream, nil, 409)
	j.State = "completed"
	if err = a.Store.SaveJob(&j, nil); err != nil {
		t.Fatal(err)
	}
	if do("GET", stream, nil, 206) != "ok" {
		t.Fatal("stream")
	}
	do("GET", art, nil, 200)
	do("GET", stream+"x", nil, 401)
	do("GET", strings.Replace(stream, ep.ID, episodes[1].ID, 1), nil, 401)
	do("GET", "Videos/"+ep.ID+"/stream?mediaSourceId="+ep.ImageTags["Primary"], nil, 401)
	if err = a.Store.Set("active_account", "b"); err != nil {
		t.Fatal(err)
	}
	do("GET", stream, nil, 401)
	do("GET", local, nil, 401)
	if err = a.Store.Set("active_account", "a"); err != nil {
		t.Fatal(err)
	}
	token = saved
	do("POST", "Sessions/Logout", nil, 204)
	do("GET", "Items", nil, 401)
	token = ""
	do("GET", stream, nil, 401)
	do("GET", local, nil, 401)
	do("GET", art, nil, 401)
}

func TestJellyfinNextUpSkipsEarlierEpisodes(t *testing.T) {
	x := &jfItem{videos: []cinemaVideo{{Episode: 1}, {Node: Node{PlayedAt: 80, Watched: true}, Episode: 2}, {Episode: 3}}}
	if v := x.nextUp(false, false); v == nil || v.Episode != 3 {
		t.Fatal(v)
	}
	x.videos[2].Watched = true
	x.videos[2].PlayedAt = 90
	if x.nextUp(false, false) != nil {
		t.Fatal("recommended a skipped episode after the finale")
	}
}
