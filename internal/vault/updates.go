package vault

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"pikpakvault/internal/update"
)

func updatePending() bool { return update.Pending() }

type updateInfo struct {
	Current    string          `json:"current"`
	Repository string          `json:"repository"`
	Available  bool            `json:"available"`
	CanInstall bool            `json:"can_install"`
	Reason     string          `json:"reason"`
	Auto       bool            `json:"auto"`
	Success    int64           `json:"success"`
	Checked    int64           `json:"checked"`
	Error      string          `json:"error"`
	Release    *update.Release `json:"release"`
	Status     update.Status   `json:"status"`
}

func (a *App) updateInfo() updateInfo {
	v := updateInfo{Current: Version, Repository: update.Repository(), Status: update.ReadStatus(update.StateDir)}
	v.CanInstall, v.Reason = update.Available(a.Store.Dir)
	if _, e := os.Stat(filepath.Join(a.Store.Dir, update.RequestName)); e == nil && !v.Status.Busy() {
		v.Status.Phase = "queued"
		v.Status.Message = "更新请求已提交，等待 systemd 更新服务启动"
	}
	_ = json.Unmarshal([]byte(a.Store.Get("update_release")), &v.Release)
	if v.Release != nil {
		v.Available = update.Newer(v.Release.Tag, Version)
	}
	_ = json.Unmarshal([]byte(a.Store.Get("update_checked")), &v.Checked)
	v.Auto = a.Store.Get("update_auto") == "true"
	_ = json.Unmarshal([]byte(a.Store.Get("update_success")), &v.Success)
	v.Error = a.Store.Get("update_error")
	return v
}
func (a *App) updatesStatus(w http.ResponseWriter, r *http.Request) error {
	writeJSON(w, 200, a.updateInfo())
	return nil
}
func (a *App) updatesCheck(w http.ResponseWriter, r *http.Request) error {
	if e := a.refreshRelease(r.Context(), false); e != nil {
		return e
	}
	writeJSON(w, 200, a.updateInfo())
	return nil
}
func (a *App) checkUpdatesDaily(ctx context.Context) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for ctx.Err() == nil {
		a.dataMu.RLock()
		if !updatePending() && a.Store.Get("import_review_required") != "true" && a.Store.Get("update_auto") == "true" {
			_ = a.refreshRelease(ctx, true)
		}
		a.dataMu.RUnlock()
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
func (a *App) refreshRelease(parent context.Context, auto bool) error {
	if !a.updateMu.TryLock() {
		return fail(409, "正在检查更新")
	}
	defer a.updateMu.Unlock()
	var last int64
	_ = json.Unmarshal([]byte(a.Store.Get("update_checked")), &last)
	if auto && now()-last < 86400 {
		return nil
	}
	ctx, cancel := context.WithTimeout(parent, 20*time.Second)
	defer cancel()
	release, e := update.NewClient().Release(ctx, "")
	if parent.Err() != nil {
		return parent.Err()
	}
	ts := jsonText(now())
	values := map[string]string{"update_checked": ts, "update_error": ""}
	if e != nil {
		values["update_error"] = e.Error()
	} else {
		values["update_success"] = ts
		values["update_release"] = jsonText(release)
	}
	tx, err := a.Store.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for key, v := range values {
		if err = setTx(tx, key, v); err != nil {
			return err
		}
	}
	return tx.Commit()
}
func (a *App) updatesInstall(w http.ResponseWriter, r *http.Request) error {
	var v struct {
		Tag     string `json:"tag"`
		Confirm bool   `json:"confirm"`
	}
	if e := decode(r, &v); e != nil {
		return e
	}
	if !v.Confirm {
		return fail(400, "请确认安装并重启服务")
	}
	if ok, reason := update.Available(a.Store.Dir); !ok {
		return fail(409, reason)
	}
	if !update.Newer(v.Tag, Version) {
		return fail(400, "目标版本必须高于当前版本")
	}
	if e := update.Submit(a.Store.Dir, v.Tag); e != nil {
		return fail(409, e.Error())
	}
	a.Store.Event("update_requested", map[string]string{"tag": v.Tag})
	writeJSON(w, 202, a.updateInfo())
	return nil
}
