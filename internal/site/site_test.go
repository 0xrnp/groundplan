package site

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/0xrnp/groundplan/internal/model"
)

func TestHandlerOnlyAnswersLocalNames(t *testing.T) {
	h, err := Handler(Data{Schema: &model.Schema{}, Stats: &model.Stats{}})
	if err != nil {
		t.Skip(err)
	}
	for host, want := range map[string]int{
		"localhost:7432": http.StatusOK, "127.0.0.1:7432": http.StatusOK, "[::1]:7432": http.StatusOK,
		"evil.example:7432": http.StatusForbidden, "192.168.1.4:7432": http.StatusForbidden,
	} {
		r := httptest.NewRequest(http.MethodGet, "/data/schema.json", nil)
		r.Host = host
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Errorf("Host %s: got %d, want %d", host, w.Code, want)
		}
	}
}

func TestPrevious(t *testing.T) {
	dir := t.TempDir()
	if d, err := Previous(dir); d.Schema != nil || err != nil {
		t.Errorf("empty folder: got %v, %v, want nothing", d, err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	const good = `{"version":1,"areas":[{"id":"a","name":"A","tables":["public.t"]}]}`
	for name, tc := range map[string]struct {
		schema string
		areas  int
		fails  bool
	}{
		"a map":            {`{"version":1,"areas":[{"id":"a","name":"A","tables":["public.t"]}]}`, 1, false},
		"a merge conflict": {`{"version":1,<<<<<<< HEAD`, 0, true},
		"a newer map":      {`{"version":99}`, 0, true},
	} {
		if err := os.WriteFile(filepath.Join(dir, "data", "schema.json"), []byte(tc.schema), 0o644); err != nil {
			t.Fatal(err)
		}
		d, err := Previous(dir)
		areas := 0
		if d.Schema != nil {
			areas = len(d.Schema.Areas)
		}
		if areas != tc.areas || (err != nil) != tc.fails {
			t.Errorf("%s: got %d areas, %v", name, areas, err)
		}
	}
}

func TestHistory(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "data"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got, err := History(dir); len(got) != 0 || err != nil {
		t.Errorf("a map from before there was a history: got %v, %v", got, err)
	}
	for text, days := range map[string]int{`[{"date":"2026-12-24","edits":[]}]`: 1, `[<<<<<<< HEAD`: -1} {
		if err := os.WriteFile(filepath.Join(dir, "data", "changes.json"), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
		if got, err := History(dir); (err != nil) != (days < 0) || (err == nil && len(got) != days) {
			t.Errorf("%s: got %v, %v", text, got, err)
		}
	}
}

func TestWriteLeavesAnotherSiteAlone(t *testing.T) {
	if _, err := app(); err != nil {
		t.Skip(err)
	}
	dir := t.TempDir()
	page := filepath.Join(dir, "index.html")
	if err := os.WriteFile(page, []byte("our docs"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Write(dir, Data{Schema: &model.Schema{}, Stats: &model.Stats{}}); err == nil {
		t.Error("wrote over a page that is not groundplan's")
	}
	if b, _ := os.ReadFile(page); string(b) != "our docs" {
		t.Errorf("index.html is now %q", b)
	}
	own := filepath.Join(dir, "map")
	for range 2 { // The second time replaces its own files.
		if err := Write(own, Data{Schema: &model.Schema{}, Stats: &model.Stats{}}); err != nil {
			t.Error(err)
		}
	}
}
