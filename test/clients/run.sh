#!/bin/sh
# The same program twice, straight to PostgreSQL and through retcon serve. Nothing it is told may be different.
#
#   python3 -m venv venv && venv/bin/pip install -r requirements.txt
#   (cd js && npm install --ignore-scripts && npx prisma generate)
#   (cd go && go build -o app .); (cd rust && cargo build); gem install --install-dir ruby/gems pg activerecord
#   the PostgreSQL JDBC driver as java/postgresql.jar, and (cd java && javac -cp postgresql.jar A.java)
# What is not there is left out.
#   PG_URL=postgresql://user:password@127.0.0.1:5432/any ./run.sh
cd "$(dirname "$0")" || exit 1
retcon="node --no-warnings $PWD/../../src/cli.js"; base=${PG_URL%/*}; at=${base##*@}; mkdir -p out; bad=0
$retcon serve "$PG_URL" --port 5439 > out/gate.log 2>&1 & gate=$!
trap 'kill $gate' EXIT; trap exit PIPE INT TERM
sleep 1
try() { # name, folder, command…
  n=$1; dir=$2; shift 2
  for k in direct through; do psql -q "$PG_URL" -c "DROP DATABASE IF EXISTS clients_${n}_$k WITH (FORCE)" -c "CREATE DATABASE clients_${n}_$k" 2> /dev/null; done
  $retcon init "$base/clients_${n}_through" > /dev/null
  (cd "$dir" && "$@" "$base/clients_${n}_direct") > "out/$n.direct" 2>&1 || { echo "$n does not run at all: see out/$n.direct"; bad=1; }
  (cd "$dir" && "$@" "${base%@*}@127.0.0.1:5439/clients_${n}_through") > "out/$n.through" 2>&1
  if diff "out/$n.direct" "out/$n.through" > "out/$n.diff"; then echo "$n: the same"; else echo "$n: DIFFERENT, see out/$n.diff"; bad=1; fi
  for k in direct through; do psql -q "$PG_URL" -c "DROP DATABASE clients_${n}_$k WITH (FORCE)"; done
}
py="$PWD/venv/bin/python"; ts="node --experimental-strip-types --no-warnings"
[ -x "$py" ] && {
try psycopg . "$py" app_psycopg.py
try cursors . "$py" app_cursors.py
try asyncpg . "$py" app_asyncpg.py
try sqlalchemy . "$py" app_sqlalchemy.py psycopg
try sqlalchemy2 . "$py" app_sqlalchemy.py psycopg2
rm -f django/shop/migrations/0*; try django django sh -c 'rm -f shop/migrations/0*; exec "$0" main.py "$1"' "$py"
}
[ -d js/node_modules ] && {
try node_postgres js node pgjs.js
try postgres_js js node postgresjs.js
try drizzle js node drizzle.js
try kysely_knex_sequelize_typeorm js node others.js
try prisma js $ts prisma.ts
}
[ -x go/app ] && try go_pgx go ./app
[ -f java/A.class ] && try jdbc java java -cp postgresql.jar:. A
[ -d ruby/gems ] && GEM_HOME=$PWD/ruby/gems GEM_PATH=$PWD/ruby/gems try active_record ruby ruby app.rb
php -m 2> /dev/null | grep -q pdo_pgsql && try php php php app.php
[ -x rust/target/debug/app ] && try rust_sqlx rust target/debug/app
exit $bad
