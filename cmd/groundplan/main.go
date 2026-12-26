// Command groundplan draws a map of a Postgres database for people who have never seen it.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/0xrnp/groundplan/internal/areas"
	"github.com/0xrnp/groundplan/internal/changes"
	"github.com/0xrnp/groundplan/internal/findings"
	"github.com/0xrnp/groundplan/internal/infer"
	"github.com/0xrnp/groundplan/internal/introspect"
	"github.com/0xrnp/groundplan/internal/model"
	"github.com/0xrnp/groundplan/internal/notes"
	"github.com/0xrnp/groundplan/internal/several"
	"github.com/0xrnp/groundplan/internal/site"
)

// version is set by the release build.
var version = "dev"

const usage = `groundplan draws a map of a Postgres database for people who have never seen it.

  groundplan open  [flags] [connection string]   look at it in your browser
  groundplan build [flags] [connection string]   write it as a website to host or commit
  groundplan version                             say which version this is

The connection string looks like postgres://user:password@host:5432/database. Leave it out to
use $DATABASE_URL, which also keeps the password out of your shell history.

groundplan reads the structure only, in a read-only transaction. It never reads your rows.
`

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "groundplan:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string, out io.Writer) error {
	if len(args) == 0 || args[0] == "help" || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprint(out, usage)
		return nil
	}
	if args[0] == "version" || args[0] == "--version" {
		fmt.Fprintln(out, "groundplan", version)
		return nil
	}
	// Arguments are never repeated in a message: a misplaced one may be a connection string.
	cmd := args[0]
	if cmd != "open" && cmd != "build" {
		return errors.New("start with open or build, as in: groundplan open postgres://user:password@host:5432/database")
	}
	fs := flag.NewFlagSet("groundplan "+cmd, flag.ContinueOnError)
	databases := fs.String("databases", "", "put several databases of this server on one map, as in orders,billing")
	history := fs.Bool("query-history", false, "also find relations in the queries pg_stat_statements has seen")
	notesFile := fs.String("notes", defaultNotes, "your team's file of right and wrong links and notes on areas")
	dir, port, quiet, regroup := new(string), new(int), new(bool), new(bool)
	if cmd == "build" {
		dir = fs.String("o", "groundplan-site", "folder to write the website to")
		regroup = fs.Bool("regroup", false, "work out the areas afresh instead of keeping the ones in the folder")
	} else {
		port = fs.Int("port", 7432, "port to open on this computer")
		quiet = fs.Bool("no-browser", false, "do not open a browser")
	}
	fs.SetOutput(io.Discard)
	if err := fs.Parse(args[1:]); errors.Is(err, flag.ErrHelp) {
		fmt.Fprintf(out, "groundplan %s [flags] [connection string]\n\n", cmd)
		fs.SetOutput(out)
		fs.PrintDefaults()
		return nil
	} else if err != nil {
		return fmt.Errorf("a flag is wrong or has no value; see groundplan %s --help", cmd)
	}
	dsn := fs.Arg(0)
	if dsn == "" {
		dsn = os.Getenv("DATABASE_URL")
	}
	if dsn == "" {
		return errors.New("give a connection string, or set DATABASE_URL")
	}
	if fs.NArg() > 1 {
		return errors.New("give one connection string, after the flags")
	}

	var before site.Data
	var past []model.Change
	if cmd == "build" {
		var err error
		if past, err = site.History(*dir); err != nil {
			return fmt.Errorf("read what changed before (mend that file, or delete it to start a new history): %w", err)
		}
		if before, err = site.Previous(*dir); err != nil && !*regroup {
			return fmt.Errorf("read the existing map (use --regroup to start over): %w", err)
		}
	}
	keep := before.Schema
	if *regroup {
		keep = nil
	}
	names := split(*databases)
	if slices.ContainsFunc(names, func(name string) bool { return strings.Contains(name, "://") || strings.Contains(name, "=") }) {
		return errors.New("--databases takes names, as in orders,billing; the connection string goes last")
	}
	asked := false
	fs.Visit(func(f *flag.Flag) { asked = asked || f.Name == "notes" })
	team, err := readNotes(*notesFile, asked)
	if err != nil {
		return err
	}
	data, err := load(ctx, out, dsn, names, *history, keep, team)
	if err != nil {
		return err
	}
	for _, stale := range team.Finish(data.Schema) {
		fmt.Fprintf(os.Stderr, "groundplan: in %s, %s\n", *notesFile, stale)
	}
	summary(out, data.Schema)
	if cmd == "build" {
		data.Changes = past
		if before.Schema != nil {
			was, now, past := several.Comparable(before.Schema, data.Schema, past)
			edits := changes.Between(was, now, upgraded(before.Stats, data.Stats))
			data.Changes = changes.Add(past, time.Now().Format(time.DateOnly), edits)
			changed(out, edits)
		}
		if err := site.Write(*dir, *data); err != nil {
			return fmt.Errorf("write the website: %w", err)
		}
		fmt.Fprintf(out, "Wrote the website to %s. Host that folder anywhere, or commit it.\n", *dir)
		return nil
	}
	return serve(ctx, out, *data, *port, !*quiet)
}

const defaultNotes = "groundplan.json"

// readNotes reads the team's file. Most have none yet, so only one that was asked for has to be there.
func readNotes(file string, asked bool) (notes.Notes, error) {
	content, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) && !asked {
		return notes.Notes{}, nil
	}
	if err != nil {
		return notes.Notes{}, fmt.Errorf("read the notes: %w", err)
	}
	n, err := notes.Read(content)
	if err != nil {
		return notes.Notes{}, fmt.Errorf("mend %s: %w", file, err)
	}
	return n, nil
}

// split reads a list such as "orders, billing", without repeats.
func split(list string) []string {
	var out []string
	for name := range strings.SplitSeq(list, ",") {
		if name = strings.TrimSpace(name); name != "" && !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	return out
}

// load reads the named databases, or the one the connection string names. If one of several cannot be
// read there is no map, since half of one would look like a whole one.
func load(ctx context.Context, out io.Writer, dsn string, names []string, history bool, before *model.Schema, team notes.Notes) (*site.Data, error) {
	if len(names) < 2 {
		name := strings.Join(names, "")
		res, err := read(ctx, dsn, name, history, before, true, team)
		if err != nil {
			return nil, err
		}
		if n := len(res.Others); n > 0 && name == "" {
			fmt.Fprintf(out, "This server has %s. To see several on one map: --databases %s,%s\n", count(n, "other database"), res.Schema.Database, res.Others[0])
		}
		return &site.Data{Schema: &res.Schema, Stats: &res.Stats}, nil
	}
	var schemas []*model.Schema
	var stats []*model.Stats
	for _, name := range names {
		res, err := read(ctx, dsn, name, history, before, false, team)
		if err != nil {
			return nil, fmt.Errorf("database %s: %w", name, err)
		}
		schemas, stats = append(schemas, &res.Schema), append(stats, &res.Stats)
	}
	schema, sizes := several.Join(schemas, stats)
	return &site.Data{Schema: schema, Stats: sizes}, nil
}

func read(ctx context.Context, dsn, database string, history bool, before *model.Schema, alone bool, team notes.Notes) (*introspect.Result, error) {
	res, err := introspect.Read(ctx, dsn, introspect.Options{Database: database, QueryHistory: history})
	if err != nil {
		return nil, err
	}
	if res.OwnQueriesOnly {
		fmt.Fprintln(os.Stderr, "groundplan: only this user's own queries could be read; the pg_read_all_stats role shows the rest")
	}
	s := &res.Schema
	s.Relations = append(s.Relations, infer.Relations(s, res.Queries)...)
	if s.Relations == nil {
		s.Relations = []model.Relation{}
	}
	if s.Tables == nil {
		s.Tables = []model.Table{}
	}
	byID := map[string]*model.Table{}
	for i := range s.Tables {
		byID[s.Tables[i].ID] = &s.Tables[i]
	}
	for i := range s.Relations {
		r := &s.Relations[i]
		r.OneToOne = byID[r.From].UniqueOn(r.FromColumns...)
	}
	// Before the areas, which are worked out from the links.
	prefix := ""
	if !alone {
		prefix = s.Database + "/"
	}
	team.Apply(s, prefix)
	areas.Assign(s, several.Areas(before, s.Database, alone))
	s.Findings = findings.Of(s)
	return res, nil
}

func summary(out io.Writer, s *model.Schema) {
	links := map[model.Certainty]int{}
	for _, r := range s.Relations {
		links[r.Certainty]++
	}
	declared, confirmed := links[model.Declared], links[model.Confirmed]
	found := len(s.Relations) - declared - confirmed
	views := 0
	for i := range s.Tables {
		if s.Tables[i].IsView() {
			views++
		}
	}
	name := s.Database
	if n := len(s.Databases); n > 0 {
		name = count(n, "database")
	}
	team := ""
	if confirmed > 0 {
		team = ", " + count(confirmed, "relation") + " your team confirmed"
	}
	fmt.Fprintf(out, "%s: %s and %s in %s, %s%s, %s found.\n", name, count(len(s.Tables)-views, "table"),
		count(views, "view"), count(len(s.Areas), "area"), count(declared, "foreign key"), team, count(found, "more relation"))
}

func count(n int, one string) string {
	if n != 1 {
		one += "s"
	}
	return fmt.Sprintf("%d %s", n, one)
}

// upgraded reports whether another major version of Postgres answered this time, as far as is known.
func upgraded(before, after *model.Stats) bool {
	was, _, _ := strings.Cut(before.ServerVersion, ".")
	now, _, _ := strings.Cut(after.ServerVersion, ".")
	return was != "" && was != now
}

// changed says in one line what is different from the map that was there.
func changed(out io.Writer, edits []model.Edit) {
	added, gone := 0, 0
	different := map[string]bool{}
	for _, e := range edits {
		switch {
		case e.Part != "" || (e.Was != "" && e.Now != ""):
			different[e.Of] = true
		case e.Was == "":
			added++
		default:
			gone++
		}
	}
	if len(edits) == 0 {
		fmt.Fprintln(out, "Nothing in the structure changed since the last build.")
		return
	}
	fmt.Fprintf(out, "Since the last build: %d new, %d gone, %d changed (tables, views and enums).\n", added, gone, len(different))
}

func serve(ctx context.Context, out io.Writer, data site.Data, port int, browser bool) error {
	h, err := site.Handler(data)
	if err != nil {
		return err
	}
	l, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return fmt.Errorf("port %d is not free; choose another with --port: %w", port, err)
	}
	url := "http://" + l.Addr().String()
	fmt.Fprintf(out, "Open %s (Ctrl-C to stop)\n", url)
	srv := &http.Server{Handler: h, ReadHeaderTimeout: 5 * time.Second}
	done := make(chan error, 1)
	go func() { done <- srv.Serve(l) }()
	if browser {
		openBrowser(url)
	}
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		stop, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		return srv.Shutdown(stop)
	}
}

// openBrowser is a convenience: the address is already printed if it fails.
func openBrowser(url string) {
	name := "xdg-open"
	if runtime.GOOS == "darwin" {
		name = "open"
	}
	if cmd := exec.Command(name, url); cmd.Start() == nil {
		go cmd.Wait() //nolint:errcheck
	}
}
