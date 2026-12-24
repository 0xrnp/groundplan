// Package site serves the map on this computer, or writes it as files any web server can host.
package site

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"

	"github.com/0xrnp/groundplan/internal/model"
)

// dist is the built web app; run "make web" to refresh it.
//
//go:embed all:dist
var dist embed.FS

type Data struct {
	Schema *model.Schema
	Stats  *model.Stats
}

// files returns the data files the web app loads, by their path in the site.
func (d Data) files() (map[string][]byte, error) {
	out := map[string][]byte{}
	for name, v := range map[string]any{"data/schema.json": d.Schema, "data/stats.json": d.Stats} {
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
		return nil, fmt.Errorf("this build has no web app in it; run \"make web\" and build again")
	}
	return web, nil
}

// PreviousAreas returns the areas of the map already in dir, or nothing when there is none.
func PreviousAreas(dir string) ([]model.Area, error) {
	path := filepath.Join(dir, "data", "schema.json")
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var s model.Schema
	if err := json.Unmarshal(b, &s); err != nil {
		return nil, fmt.Errorf("%s is not a map groundplan can read: %w", path, err)
	}
	if s.Version > model.Version {
		return nil, fmt.Errorf("%s was written by a newer groundplan; update this one", path)
	}
	return s.Areas, nil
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
	for name, b := range files {
		path := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(path, b, 0o644); err != nil {
			return err
		}
	}
	return nil
}

// Handler serves the site to this computer only.
func Handler(d Data) (http.Handler, error) {
	web, err := app()
	if err != nil {
		return nil, err
	}
	files, err := d.files()
	if err != nil {
		return nil, err
	}
	mux := http.NewServeMux()
	for name, b := range files {
		mux.HandleFunc("GET /"+name, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write(b) //nolint:errcheck // The browser went away.
		})
	}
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
