# groundplan

[![ci](https://github.com/0xrnp/groundplan/actions/workflows/ci.yml/badge.svg)](https://github.com/0xrnp/groundplan/actions/workflows/ci.yml)
[![release](https://img.shields.io/github/v/release/0xrnp/groundplan)](https://github.com/0xrnp/groundplan/releases)

Understand a Postgres database you have never seen. groundplan draws it as a map: areas of tables that
belong together, down to every table, column and link, including the links no foreign key declares.

**[Try the live demo](https://groundplan.0xrnp.in/)**, with nothing to install.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/map-dark.webp">
  <img src="docs/map-light.webp" alt="A map of 184 tables in 16 coloured areas such as Customers, Plans and Wallets, with lines between the areas that are linked">
</picture>

It is one program that runs on your computer. It connects read-only, never reads the rows in your tables,
and sends nothing anywhere.

## What it shows

**The whole, then the parts.** Zoom into an area, then a table, and back out. Each table says what uses it,
what it points to, and what deleting a row would do.

![The wallets table in the middle, the tables that point to it on the left, those it points to on the right, and a panel with the details](docs/table.webp)

**The way from one table to another.** Press `p` and choose where to go. You get the joins, what each one
means, the SQL to copy, and a warning when a join would count rows more than once.

![The path from charges to payments through fees and invoices, with the SQL beside it](docs/path.webp)

**What changed.** Each build compares the database with the one before and keeps a history, so you can read
what last week's migrations did.

![A list of days, each with the tables, columns and indexes that were added, changed or dropped](docs/changes.webp)

**What is worth a look.** Tables without a primary key, foreign keys without an index, and indexes that
another one covers, the largest tables first. It stays quiet when it cannot tell, and some of what it lists
may be on purpose.

**What your team knows.** Without a foreign key, a link is a guess. Someone who knows the database can say
whether it is right or wrong with one click, and you can [turn guesses off](#what-your-team-knows).

**Several databases together.** When each service has a database of its own on one server, see them on one
map: what is in each, and which columns point to rows in another. Postgres cannot declare or check those.

![Three databases, support, billing and shop, with dashed lines that say which column of one points to which table of another](docs/databases.webp)

Press `?` anywhere for an explanation of what is under the mouse, and `/` to search.

The pictures show the open source schema of [Lago](https://github.com/getlago/lago), except the last, which
is made up.

## Install

With [Homebrew](https://brew.sh), on macOS or Linux:

```sh
brew install 0xrnp/tap/groundplan
```

Or download it for macOS or Linux from the [releases page](https://github.com/0xrnp/groundplan/releases),
unpack it, and put `groundplan` on your `PATH`. The program is not signed, so on macOS run
`xattr -d com.apple.quarantine groundplan` once after a download from the browser.

It works with Postgres 13 and newer.

## Look at a database

```sh
groundplan open postgres://user:password@localhost:5432/shop
```

It opens a page that only your computer can reach. Set `DATABASE_URL` instead of passing the connection
string to keep the password out of your shell history. Any user that can connect will do: it needs no
rights on the tables.

For several databases of the same server, name them. The rest of the connection string is used for each:

```sh
groundplan open --databases shop,billing,support postgres://user:password@localhost:5432/
```

`build` takes `--databases` too.

## What your team knows

A link without a foreign key is groundplan's guess, drawn dashed with its reason. If you know the database,
open the table and press **Right** or **Wrong**. A right link is drawn as confirmed by your team, and a wrong
one goes away.

The answers are saved in `groundplan.json`, in the folder where you ran `groundplan open`. Commit it, and
everyone who runs groundplan there gets the same map. A map made with `build` cannot save: there an answer
only lasts until the page is closed, and **Copy line** gives you the line to add to the file.

You can also edit the file by hand:

```json
{
  "guesses": true,
  "links": [
    {"from":"public.refunds","column":"customer_id","to":"public.customers","toColumn":"id","right":false},
    {"from":"public.refunds","column":"order_id","to":"public.orders","toColumn":"id","right":true}
  ],
  "areas": {
    "Orders": "Ask the shop team."
  }
}
```

- `links` can hold a right link that groundplan did not find. A foreign key always wins over the file.
- `areas` puts a short note on an area, by its name. Notes show where tables are grouped by area, not by schema.
- With several databases, names start with the database, as in `shop/public.orders` and `shop/Orders`.

**No guesses at all.** Set `"guesses": false` in the file to turn them off for the whole team, or use
`--no-guesses` for one run. To hide them only for yourself, tick **Facts only** on the page.

`--notes` reads another file. groundplan says so when a line no longer fits the database, for example after
a column is renamed.

## Share it with a team

```sh
groundplan build -o docs/database
```

This writes a small website. Commit the folder, or host it on anything that serves files.

Host it where only the right people can open it, and note that GitHub Pages is usually public, even for a
private repository. The files hold the names of your tables and columns, comments, defaults, enum values,
the SQL of views, checks, indexes and triggers, and row counts and sizes. They hold no rows. The notes you write in `groundplan.json` about areas are copied into them. The arguments
of triggers are left out, because webhooks keep keys there, but a secret written into a view or a default
would be copied.

Run it again after a migration, into the same folder:

- `data/schema.json` only changes when the structure does (or, with `--query-history`, the queries).
- `data/changes.json` gets a new day when something is different. A renamed table or column shows as one
  gone and one new.
- `data/stats.json` holds row counts and sizes, which change on their own. Leave it out of Git if you do
  not want that noise.

Tables stay in the area they were in, and new ones join the area they are linked to most. To rename an
area, change its `name` under `areas` in `data/schema.json`; the next build keeps it. `--regroup` works
the areas out afresh.

When two branches conflict in the folder, take the main branch's version of it and build again.

### Keep it up to date

This GitHub workflow builds the map whenever a migration reaches the main branch. It never sees your real
database: it runs your migrations on an empty one and maps that. Change the marked lines.

```yaml
name: database map
on:
  push:
    branches: [main]
    paths: ["db/migrations/**"] # where your migrations are

concurrency: database-map # One at a time, so that two runs do not push over each other.

jobs:
  map:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    services:
      postgres:
        image: postgres:18
        env:
          POSTGRES_PASSWORD: postgres
          POSTGRES_DB: shop # the name the map shows
        ports: ["5432:5432"]
        options: --health-cmd pg_isready --health-interval 2s --health-retries 30
    env:
      DATABASE_URL: postgres://postgres:postgres@127.0.0.1:5432/shop # the same name
    steps:
      - uses: actions/checkout@v7
        with:
          ref: main
      - run: npm ci && npm run migrate # how your project sets up its database
      - name: Build the map
        run: |
          curl -fsSL https://github.com/0xrnp/groundplan/releases/latest/download/groundplan_linux_amd64.tar.gz | tar -xz -C /tmp groundplan
          /tmp/groundplan build -o docs/database
          rm docs/database/data/stats.json # An empty database has no sizes to show.
      - name: Commit it if it changed
        run: |
          git add docs/database
          git diff --cached --quiet && exit 0
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git commit -m "Update the database map"
          git pull --rebase
          git push
```

## Links without a foreign key

A dashed amber line is a link groundplan worked out, and the table's page says why:

- the column's name and type match another table's key, and whether it is indexed
- a view joins on it
- with `--query-history`, queries recorded by `pg_stat_statements` join on it

Between databases, names and types are all there is to go by. A column that fits a table in its own database
is never linked to another one, and one that fits tables in two other databases is left alone.

To see how far to trust them, a test hides every foreign key of a real database and counts how many come
back. "Right" compares with the real key, where the column has one:

| Schema | Tables | Keys found again | Likely ones right | Possible ones right |
| --- | --- | --- | --- | --- |
| GitLab | 1,140 | 78% | 99.6% | 91% |
| Lago | 184 | 96% | 100% | 100% |
| Pagila | 15 | 100% | 100% | 100% |

These schemas name their columns well. Expect less from one that does not.

## Working on it

You need Go 1.27, Node and pnpm.

```sh
make build   # ./groundplan, with the web app inside
make check   # Go tests, formatting and types
make e2e     # browser tests, with made-up databases
```

Before the first `make e2e`, run `cd web && pnpm exec playwright install chromium webkit`. The checks on
GitHub also run them in Firefox.

Two settings make `make test` compare with real databases:

- `GROUNDPLAN_TEST_DSNS`, one or more connection strings: measures the table above, and compares the
  foreign keys listed as having no index with what Postgres's own planner says (Postgres 16 or newer).
- `GROUNDPLAN_TEST_SERVER`, a server whose user may create databases: makes a small awkward database there,
  checks everything listed as worth a look, and drops it again.

## Not here yet

AI explanations with your own key, a comment on pull requests that says what a migration changes, and
databases other than Postgres.

## Licence

[MIT](LICENSE)
