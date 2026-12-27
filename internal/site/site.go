// Package site serves the map on this computer, or writes it as files any web server can host.
package site

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"

	"github.com/0xrnp/groundplan/internal/model"
)

// dist is the built web app; run "make web" to refresh it.
//
//go:embed all:dist
var dist embed.FS

type Data struct {
	Schema  *model.Schema
	Stats   *model.Stats
	Changes []model.Change // Newest first.
}

// files returns the data files the web app loads, by their path in the site.
func (d Data) files() (map[string][]byte, error) {
	out := map[string][]byte{}
	if d.Changes == nil {
		d.Changes = []model.Change{}
	}
	for name, v := range map[string]any{"data/schema.json": d.Schema, "data/stats.json": d.Stats, "data/changes.json": d.Changes} {
		b, err := json.MarshalIndent(v, "", " ") // One value per line, so a Git diff is readable.
		if err != nil {
			return nil, fmt.Errorf("encode %s: %w", name, err)
		}
		out[name] = append(b, '\n')
	}
	return out, nil
}

func app() (fs.FS, error) {
	web, err := fs.Sub(dist, "dist")
	if err != nil {
		return nil, err
	}
	if _, err := fs.Stat(web, "index.html"); err != nil {
		return nil, errors.New("this build has no web app in it, which is what go install gives; use a release, or run \"make build\" in a copy of the repository")
	}
	return web, nil
}

// Previous returns the map already in dir, with no Schema when there is none. Its history is read
// apart, by History, so that a broken map does not take that along.
func Previous(dir string) (Data, error) {
	var schema model.Schema
	var stats model.Stats
	path := filepath.Join(dir, "data", "schema.json")
	if found, err := readJSON(path, &schema); err != nil || !found {
		return Data{}, err
	}
	if schema.Version > model.Version {
		return Data{}, fmt.Errorf("%s was written by a newer groundplan; update this one", path)
	}
	// Some keep this file out of Git; the map is complete without it.
	readJSON(filepath.Join(dir, "data", "stats.json"), &stats) //nolint:errcheck
	return Data{Schema: &schema, Stats: &stats}, nil
}

// History returns what earlier builds into dir found different, or nothing when there is none.
func History(dir string) ([]model.Change, error) {
	var changes []model.Change
	_, err := readJSON(filepath.Join(dir, "data", "changes.json"), &changes)
	return changes, err
}

func readJSON(path string, into any) (found bool, err error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if err := json.Unmarshal(b, into); err != nil {
		return false, fmt.Errorf("%s is not a file groundplan can read: %w", path, err)
	}
	return true, nil
}

// Write saves the site under dir. It replaces its own files and leaves any others alone.
func Write(dir string, d Data) error {
	_, page := os.Stat(filepath.Join(dir, "index.html"))
	if _, ours := os.Stat(filepath.Join(dir, "data", "schema.json")); page == nil && ours != nil {
		return fmt.Errorf("%s already has an index.html that is not groundplan's; choose another folder with -o", dir)
	}
	web, err := app()
	if err != nil {
		return err
	}
	files, err := d.files()
	if err != nil {
		return err
	}
	err = fs.WalkDir(web, ".", func(name string, e fs.DirEntry, err error) error {
		if err != nil || e.IsDir() {
			return err
		}
		files[name], err = fs.ReadFile(web, name)
		return err
	})
	if err != nil {
		return err
	}
	// The next build compares with schema.json, so it goes last: if this one is cut short, the next
	// finds the same differences again instead of missing them.
	const last = "data/schema.json"
	for name, b := range files {
		if name != last {
			if err := Replace(filepath.Join(dir, filepath.FromSlash(name)), b); err != nil {
				return err
			}
		}
	}
	return Replace(filepath.Join(dir, filepath.FromSlash(last)), files[last])
}

// Replace writes a file whole or not at all, and keeps who may read and write it.
func Replace(path string, b []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	mode := fs.FileMode(0o644)
	if was, err := os.Stat(path); err == nil {
		mode = was.Mode().Perm()
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".groundplan-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name()) //nolint:errcheck // It is gone once renamed.
	_, err = f.Write(b)
	if err := errors.Join(err, f.Chmod(mode), f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

// Handler serves the site to this computer only. save records an answer the page sends, as JSON, and
// returns the map with it.
func Handler(d Data, save func(answer []byte) (Data, error)) (http.Handler, error) {
	web, err := app()
	if err != nil {
		return nil, err
	}
	files, err := d.files()
	if err != nil {
		return nil, err
	}
	var mu sync.Mutex // Guards files, and lets one answer at a time change the team's file.
	mux := http.NewServeMux()
	for name := range files {
		mux.HandleFunc("GET /"+name, func(w http.ResponseWriter, _ *http.Request) {
			mu.Lock()
			b := files[name]
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			w.Write(b) //nolint:errcheck // The browser went away.
		})
	}
	// Only groundplan's own page may write: a page elsewhere can send a request here without reading the reply.
	mux.Handle("POST /answer", http.NewCrossOriginProtection().Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// A browser asks first before it sends this type to another site, and nothing here says yes.
		if r.Header.Get("Content-Type") != "application/json" {
			http.Error(w, "send JSON", http.StatusUnsupportedMediaType)
			return
		}
		answer, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<16))
		if err != nil {
			http.Error(w, "the answer could not be read", http.StatusBadRequest)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		d, err := save(answer)
		if err != nil {
			http.Error(w, err.Error(), http.StatusConflict)
			return
		}
		next, err := d.files()
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		files = next
		w.WriteHeader(http.StatusNoContent)
	})))
	mux.Handle("GET /", http.FileServerFS(web))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// A web page elsewhere can point its own domain at 127.0.0.1 and read the schema, unless
		// the name it asked for is checked.
		host, _, err := net.SplitHostPort(r.Host)
		if err != nil {
			host = r.Host
		}
		if ip := net.ParseIP(host); host != "localhost" && (ip == nil || !ip.IsLoopback()) {
			http.Error(w, "groundplan only answers on localhost", http.StatusForbidden)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		mux.ServeHTTP(w, r)
	}), nil
}
