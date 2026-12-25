package introspect_test

import (
	"context"
	"encoding/json"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/0xrnp/groundplan/internal/findings"
	"github.com/0xrnp/groundplan/internal/introspect"
	"github.com/0xrnp/groundplan/internal/model"
)

var indexUsed = regexp.MustCompile(`(?:Index (?:Only )?Scan using|Bitmap Index Scan on) ("[^"]+"|\S+)`)

// TestUnindexedKeys asks Postgres itself: with whole-table reads switched off, its planner uses an
// index for a foreign key's columns whenever it can. One that does not start with any of them does
// not count, since that means walking all of it. It needs Postgres 16 or newer.
func TestUnindexedKeys(t *testing.T) {
	dsns := strings.Fields(os.Getenv("GROUNDPLAN_TEST_DSNS"))
	if len(dsns) == 0 {
		t.Skip("GROUNDPLAN_TEST_DSNS is not set")
	}
	for _, dsn := range dsns {
		res, err := introspect.Read(t.Context(), dsn, introspect.Options{})
		if err != nil {
			t.Fatal(err)
		}
		conn, err := pgx.Connect(t.Context(), dsn)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close(t.Context())
		if _, err := conn.Exec(t.Context(), "set default_transaction_read_only = on; set enable_seqscan = off"); err != nil {
			t.Fatal(err)
		}
		t.Run(res.Schema.Database, func(t *testing.T) {
			reported := map[string]bool{}
			for _, f := range findings.Of(&res.Schema) {
				if f.Kind == model.UnindexedKey {
					reported[f.Table+" "+strings.Join(f.Columns, "+")] = true
				}
			}
			keys, empty, ties, wrong := 0, 0, 0, []string{}
			for _, r := range res.Schema.Relations {
				i := slices.IndexFunc(res.Schema.Tables, func(t model.Table) bool { return t.ID == r.From })
				table := res.Schema.Tables[i]
				var where []string
				for n, c := range r.FromColumns {
					where = append(where, pgx.Identifier{c}.Sanitize()+" = $"+strconv.Itoa(n+1))
				}
				// The raw protocol, since $1 stays without a value.
				results, err := conn.PgConn().Exec(t.Context(), "explain (generic_plan) select 1 from "+
					pgx.Identifier{table.Schema, table.Name}.Sanitize()+" where "+strings.Join(where, " and ")).ReadAll()
				if err != nil {
					t.Fatal(err)
				}
				plan := ""
				for _, row := range results[0].Rows {
					plan += string(row[0]) + "\n"
				}
				name := r.From + " " + strings.Join(r.FromColumns, "+")
				if strings.Contains(plan, "One-Time Filter: false") {
					empty++ // A partitioned table without partitions: there is nothing to plan.
					continue
				}
				keys++
				// Which index it chose, on the table or the partition that was planned, and whether another
				// one starts with these columns. On a small table both cost the same, so that is a tie.
				uses, other := false, false
				if m := indexUsed.FindStringSubmatch(plan); m != nil && strings.Contains(plan, "Index Cond") {
					if err := conn.QueryRow(t.Context(), `
						select coalesce(bool_or(fits and relname = $1), false),
							coalesce(bool_or(fits and whole and indrelid = $3::regclass), false)
						from (
							select i.indrelid, c.relname, a.attname::text = any($2) as fits,
								coalesce(pg_get_expr(i.indpred, i.indrelid, true) = quote_ident(a.attname) || ' IS NOT NULL', true) as whole
							from pg_index i
							join pg_class c on c.oid = i.indexrelid
							join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
							where i.indisvalid and i.indrelid in (
								select $3::regclass union all select relid from pg_partition_tree($3::regclass))
						) first`,
						strings.Trim(m[1], `"`), r.FromColumns, pgx.Identifier{table.Schema, table.Name}.Sanitize()).Scan(&uses, &other); err != nil {
						t.Fatal(err)
					}
				}
				switch {
				case !uses && other && !reported[name]:
					ties++
				case uses == reported[name]:
					wrong = append(wrong, name+"\n"+plan)
				}
			}
			t.Logf("%d foreign keys asked about, %d reported as unindexed, %d ties, %d on empty partitioned tables", keys, len(reported), ties, empty)
			if len(wrong) > 0 {
				t.Errorf("Postgres disagrees about %d, such as:\n%s", len(wrong), strings.Join(wrong[:min(3, len(wrong))], "\n"))
			}
		})
	}
}

const awkward = `
create table users (id int primary key, email text constraint users_email_key unique, name text, code text);
create unique index a_same_rule on users (email);
create index a_same_as_the_key on users (id);
create index code_c on users (code collate "C");
create index code_down on users (code desc);
create index code_pattern on users (code text_pattern_ops);
create index code_carries on users (code) include (email);
create index code_open on users (code) where name is null;
create index code_name on users (code, name);
create index lower_name on users (lower(name));
create index lower_name_code on users (lower(name), code);
create table later (id int primary key, at int constraint later_key unique deferrable);
create unique index now_key on later (at);

create table orders (
	id int primary key, "User" int references users, shop int references users, seller int references users,
	buyer int references users, unique (shop, id), exclude using hash (seller with =));
create index orders_user on orders ("User") where "User" is not null;
create index orders_buyer on orders (buyer) where shop > 5;

create table no_key (code int not null, spare int unique);
create unique index no_key_code on no_key (code);

create table by_part (id int, owner int references users) partition by range (id);
create table by_part_1 partition of by_part for values from (0) to (10);
create index on by_part_1 (owner);
create table whole (id int, owner int references users) partition by range (id);
create table whole_1 partition of whole for values from (0) to (10);
create table replica (id int not null, x int) partition by range (id);
create table replica_1 partition of replica for values from (0) to (10);
create unique index replica_a on replica (id);
create unique index replica_b on replica (id);
alter table replica_1 replica identity using index replica_1_id_idx1;

create function hook() returns trigger language plpgsql as 'begin return new; end';
create trigger webhook after insert on users for each row execute function hook('https://example.com', '{"Authorization": "Bearer SECRET"}');
create trigger plain after insert on users for each row execute function hook();
`

// TestFindings builds a small awkward database, so that what the reader says about indexes and what
// is made of it are tested together. Set GROUNDPLAN_TEST_SERVER to a connection string whose user may
// create databases; the test makes one of its own there and drops it.
func TestFindings(t *testing.T) {
	server := os.Getenv("GROUNDPLAN_TEST_SERVER")
	if server == "" {
		t.Skip("GROUNDPLAN_TEST_SERVER is not set")
	}
	const name = "groundplan_awkward_test"
	conn, err := pgx.Connect(t.Context(), server)
	if err != nil {
		t.Fatal(err)
	}
	// Fails when it already exists, so nothing of anyone's is ever replaced.
	if _, err := conn.Exec(t.Context(), "create database "+name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := conn.Exec(context.Background(), "drop database "+name); err != nil {
			t.Error(err)
		}
		conn.Close(context.Background())
	})
	u, err := url.Parse(server)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	fill, err := pgx.Connect(t.Context(), u.String())
	if err != nil {
		t.Fatal(err)
	}
	_, err = fill.Exec(t.Context(), awkward)
	fill.Close(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	res, err := introspect.Read(t.Context(), u.String(), introspect.Options{})
	if err != nil {
		t.Fatal(err)
	}
	// The same database, asked for by name through a connection to another one.
	byName, err := introspect.Read(t.Context(), server, introspect.Options{Database: name})
	if err != nil {
		t.Fatal(err)
	}
	if byName.Schema.Database != name || len(byName.Schema.Tables) != len(res.Schema.Tables) || slices.Contains(byName.Others, name) {
		t.Errorf("asked for %s, got %s with %d tables beside %v", name, byName.Schema.Database, len(byName.Schema.Tables), byName.Others)
	}
	if first, err := introspect.Read(t.Context(), server, introspect.Options{}); err != nil || !slices.Contains(first.Others, name) {
		t.Errorf("a new database is not among the others (%v)", err)
	}
	if b, err := json.Marshal(res); err != nil || strings.Contains(string(b), "SECRET") {
		t.Errorf("a key in a trigger's arguments was read into the map (%v)", err)
	}
	triggers := res.Schema.Tables[slices.IndexFunc(res.Schema.Tables, func(t model.Table) bool { return t.Name == "users" })].Triggers
	if len(triggers) != 2 || !strings.HasSuffix(triggers[0].Definition, "hook()") || !strings.HasSuffix(triggers[1].Definition, "hook(...)") {
		t.Errorf("got triggers %+v, want both, the second without its arguments", triggers)
	}
	var got []string
	for _, f := range findings.Of(&res.Schema) {
		got = append(got, strings.Join(strings.Fields(strings.Join([]string{
			string(f.Kind), strings.TrimPrefix(f.Table, "public."), strings.Join(f.Columns, "+"), f.Index, f.CoveredBy}, " ")), " "))
	}
	want := []string{
		"no-primary-key no_key code no_key_code",
		"unindexed-foreign-key orders buyer orders_buyer",
		"no-primary-key replica id replica_a",
		"redundant-index replica replica_a replica_b",
		"redundant-index users a_same_as_the_key users_pkey",
		"redundant-index users a_same_rule users_email_key",
		"redundant-index users lower_name lower_name_code",
		"no-primary-key whole",
		"unindexed-foreign-key whole owner",
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("got\n  %s\nwant\n  %s", strings.Join(got, "\n  "), strings.Join(want, "\n  "))
	}
}
