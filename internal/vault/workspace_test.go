package vault

import (
	"encoding/json"
	"fmt"
	"sync"
	"testing"
)

func TestWorkspaceSwitchAndPurge(t *testing.T) {
	a, _ := testApp(t)
	addAccount(t, a, "b", "user-b")
	sessionForTest(t, a)
	h := a.Handler(nil)
	db := a.Store.DB
	exec := func(query string) {
		t.Helper()
		if _, e := db.Exec(query); e != nil {
			t.Fatal(e)
		}
	}
	exec(`INSERT INTO nodes(id,parent_id,name,kind,trashed,created,modified) VALUES ('p','root','P','folder',1,1,1),('c','p','C','file',1,1,1)`)
	j, e := a.Store.NewJob("a", "import", "original", JobData{})
	if e != nil {
		t.Fatal(e)
	}
	exec(`CREATE TRIGGER reject_root BEFORE INSERT ON jobs WHEN NEW.kind='root' BEGIN SELECT RAISE(ABORT,'fail');END`)
	activate := func() int {
		return request(t, h, "POST", "/api/v1/accounts/b/activate", map[string]any{}, "test-csrf").Code
	}
	if activate() < 400 || a.active() != "a" {
		t.Fatal("failed switch committed")
	}
	old, _ := a.Store.Job(j.ID)
	if old.State != "queued" {
		t.Fatal(old)
	}
	exec("DROP TRIGGER reject_root")
	if activate() != 202 || a.active() != "b" || a.scanInfo("b").Phase != "准备目录" {
		t.Fatal("switch failed")
	}
	old, _ = a.Store.Job(j.ID)
	if old.State != "paused" {
		t.Fatal(old)
	}
	exec("UPDATE jobs SET state='cancelled'")
	body := map[string]any{"account_id": "a", "ids": []string{"p", "c"}, "action": "purge", "preview": true}
	post := func(code int) string {
		t.Helper()
		w := request(t, h, "POST", "/api/v1/files/action", body, "test-csrf")
		if w.Code != code {
			t.Fatal(w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	post(409)
	body["account_id"] = "b"
	var preview struct {
		Snapshot       string
		Folders, Files int
		Paths          []string
	}
	if e = json.Unmarshal([]byte(post(200)), &preview); e != nil || preview.Files != 1 || preview.Folders != 1 || preview.Paths[1] != "/P/C" {
		t.Fatal(e, preview)
	}
	body["ids"] = []string{"p"}
	body["snapshot"] = preview.Snapshot
	body["preview"] = false
	body["confirm"] = true
	exec("UPDATE nodes SET name='changed' WHERE id='c'")
	post(409)
	exec("UPDATE nodes SET name='C' WHERE id='c'")
	post(200)
	if n, _ := a.Store.AllNodes("b"); len(n) != 0 {
		t.Fatal(n)
	}
}

func TestWorkspaceScopeAndBatches(t *testing.T) {
	a, _ := testApp(t)
	sessionForTest(t, a)
	h := a.Handler(nil)
	db := a.Store.DB
	if _, e := db.Exec(`INSERT INTO nodes(id,parent_id,name,kind,created,modified) VALUES ('p','root','P','folder',1,1),('sub','p','S','folder',1,1),('out','root','film','file',1,1);
 WITH RECURSIVE nums(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM nums WHERE i<502)
 INSERT INTO nodes(id,parent_id,name,kind,created,modified) SELECT 'f'||i,'sub','film'||i,'file',1,1 FROM nums`); e != nil {
		t.Fatal(e)
	}
	path := "/api/v1/files?view=files&parent=p&scope=folder&search=film"
	get := func(url string) string {
		w := request(t, h, "GET", url, nil, "test-csrf")
		if w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		return w.Body.String()
	}
	var page struct {
		Total int
		Files []Node
		Items []Node
	}
	if e := json.Unmarshal([]byte(get(path)), &page); e != nil || page.Total != 502 || len(page.Files) != 100 || page.Files[0].ParentPath != "/P/S" {
		t.Fatal(e, page.Total)
	}
	if e := json.Unmarshal([]byte(get(path+"&snapshot=1")), &page); e != nil || len(page.Items) != 502 {
		t.Fatal(e, len(page.Items))
	}
	ids := []string{"stale"}
	for _, n := range page.Items[1:] {
		ids = append(ids, n.ID)
	}
	w := request(t, h, "POST", "/api/v1/files/action", map[string]any{"account_id": "a", "ids": ids, "action": "move", "parent_id": "root", "batch": true}, "test-csrf")
	var res struct {
		Succeeded int
		Failed    map[string]string
	}
	if e := json.Unmarshal(w.Body.Bytes(), &res); e != nil || res.Succeeded != 501 || len(res.Failed) != 1 {
		t.Fatal(w.Body.String())
	}
	jobs, _ := a.Store.Jobs()
	if len(jobs) != 2 {
		t.Fatal(len(jobs))
	}
}
func TestWorkspaceFilteredRetry(t *testing.T) {
	a, _ := testApp(t)
	sessionForTest(t, a)
	addAccount(t, a, "b", "user-b")
	h := a.Handler(nil)
	db := a.Store.DB
	if _, e := db.Exec(`WITH RECURSIVE nums(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM nums WHERE i<504)
 INSERT INTO jobs(id,account_id,kind,title,state,data,created,updated) SELECT 'job'||i,CASE WHEN i=504 THEN 'b' ELSE 'a' END,'import',CASE WHEN i=503 THEN 'omit' ELSE 'match' END,'failed','{}',i,i FROM nums`); e != nil {
		t.Fatal(e)
	}
	w := request(t, h, "GET", "/api/v1/jobs?account=a&search=match&status=failed&limit=50&page=10", nil, "test-csrf")
	var page struct {
		Total   int
		Jobs    []Job
		Summary jobRetrySummary `json:"retry_summary"`
	}
	if e := json.Unmarshal(w.Body.Bytes(), &page); e != nil || len(page.Jobs) != 2 || page.Total != 502 || page.Summary.Count != 502 {
		t.Fatal(w.Body.String())
	}
	retry := func() int {
		return request(t, h, "POST", "/api/v1/jobs/retry-all", map[string]any{"account_id": "a", "filter": jobFilter{"a", "match", "failed"}, "snapshot": page.Summary.Snapshot}, "test-csrf").Code
	}
	db.Exec("UPDATE jobs SET title=CASE WHEN id='job1' THEN 'omit' ELSE 'match' END WHERE id IN ('job1','job503')")
	if retry() != 409 {
		t.Fatal("stale filter accepted")
	}
	db.Exec("UPDATE jobs SET title=CASE WHEN id='job503' THEN 'omit' ELSE 'match' END WHERE id IN ('job1','job503')")
	if code := retry(); code < 200 || code >= 300 {
		t.Fatal(code)
	}
	for _, i := range []int{1, 502, 503, 504} {
		j, _ := a.Store.Job(fmt.Sprint("job", i))
		if (j.State == "queued") != (i <= 502) {
			t.Fatal(j)
		}
	}
}
func TestWorkspaceScanAndSettings(t *testing.T) {
	a, _ := testApp(t)
	sessionForTest(t, a)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, e := a.requestScan(false); e != nil {
				t.Error(e)
			}
		}()
	}
	wg.Wait()
	a.Store.Set("scan_minutes", "10")
	a.scheduleScan()
	jobs, _ := a.Store.Jobs()
	if len(jobs) != 1 {
		t.Fatal(len(jobs))
	}
	tx, _ := a.Store.DB.Begin()
	full, e := ensureScanTx(tx, "a", true)
	if e != nil || full.ID != jobs[0].ID || full.Title != "核对已转移的全部文件" {
		tx.Rollback()
		t.Fatal(e, full)
	}
	tx.Commit()
	a.Store.Set("last_scan", "99")
	a.Store.Set("last_scan:a", "43")
	a.Store.Set("scan_error:a", "broken")
	addAccount(t, a, "b", "user-b")
	if sa, sb := a.scanInfo("a"), a.scanInfo("b"); sa.Last != 43 || sa.Next <= sb.Next || sb.Last != 0 || sb.Error != "" || sa.Error != "broken" {
		t.Fatal(sa, sb)
	}
	w := request(t, a.Handler(nil), "PATCH", "/api/v1/settings", map[string]any{"update_auto": true}, "test-csrf")
	if w.Code != 200 || !a.updateInfo().Auto {
		t.Fatal(w.Body.String())
	}
	if repairAllowed("off", 5, true) || !repairAllowed("auto", 0, false) || repairAllowed("follow", 0, false) {
		t.Fatal("repair policy")
	}
}
func TestWorkspaceManualRepairSkipsOldUploads(t *testing.T) {
	a, _ := testApp(t)
	m := addMonitor(t, a, telDriveFixture(t))
	a.Store.Set("repair:"+m.ID, "off")
	if j := runTDScan(t, a, m); j.State != "completed" {
		t.Fatal(j)
	}
	old := tdUploadJob(t, a, "a")
	if _, e := a.Store.DB.Exec("UPDATE jobs SET state='cancelled' WHERE kind IN ('teldrive_upload','sync')"); e != nil {
		t.Fatal(e)
	}
	if j := runTDScan(t, a, m); j.State != "completed" {
		t.Fatal(j)
	}
	if tdUploadJob(t, a, "a").ID != old.ID {
		t.Fatal("manual policy requeued old upload")
	}
}
