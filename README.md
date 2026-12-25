# Retcon

**Take one action out of history. Keep everything that did not depend on it.**

AI agents write to shared databases all day. One of them gets something wrong, and by the time anybody notices, other agents and people have read it, acted on it, and moved on. Restoring a backup throws away everyone's work. Undoing the one bad write leaves every decision that was based on it standing.

Retcon sits between your agents and the database and remembers what each action read, changed and sent. When you take an action out (or correct it), it works out what today should look like:

* An action that could not have seen anything different is left exactly as it is.
* An action that did see something different is done again: code is re-run, and an agent is asked again with what it now would have seen.
* Messages and payments that already went out are listed, with what they should have said, so somebody can put them right.

An agent only has to think again if what it saw would have been different.

![Ten agents run a night rescue. Correcting one wrong word moves the rope team, the phone fix and the drone to the right gully.](docs/rescue.jpg)

In [the recorded rescue](examples/rescue), ten real agents took 86 actions between them after an operator typed the wrong place name. Correcting that one word put 22 decisions back in front of seven agents. They kept ten and changed twelve. Three agents were never asked at all, and three messages that had already gone out were listed for correction.

## Try it

**It has been tried on agents that did not know about it.** Five Claude agents ran a school kitchen with plain `psql`, and one child's allergy had been read wrongly before they began. [What happened, and what Retcon made of it](examples/kitchen/README.md). Then six agents [moved a museum](examples/museum/README.md), four of them at the same time, and one word was wrong from the start. And when a [choir](examples/choir/README.md) had planned its tour around the wrong day, another agent found the mistake and put it right with the help text as its only manual.

**You may not need it.** We gave fourteen agents the same repair at [an animal shelter](examples/shelter/README.md), half of them with Retcon and half with a backup and a complete audit log. It was a draw. Where decisions follow rules, a good agent writes a small program and runs the week again. Where people had to be asked, the agents without Retcon wrote a small Retcon of their own. What you get here is that program, tested, for any schema and for PostgreSQL too, and the complete record it needs: most audit logs do not say what anybody looked at. If you happen to have one that does, [Retcon can start from it](#if-the-mistake-was-made-before-you-had-retcon), after the fact.

The [demo page](https://claude.ai/artifact/4vtpgCs3729H2HtMNzK9PR) runs all of this in your browser. On your own machine you need Node 22.16 or newer. SQLite is built in, so there is nothing else to install.

```sh
git clone https://github.com/rajat1299/claude-experiment retcon && cd retcon
npm link                                        # gives you the retcon command

retcon demo shop.db                             # a small shop with a mistake in its past
retcon studio shop.db --code examples/company.js
```

The demo prints which action is the mistake. An agent mixed up two kettles, so give it the right one and see what follows:

```sh
retcon show shop.db 65
retcon amend shop.db 65 '{"product": "alta"}' --code examples/company.js
```

`undo`, `amend`, `restore`, `distrust` and `back` only show what would happen until you add `--apply`. `--code` is there because the shop's agents are plain functions, and Retcon needs them to do their work again (JavaScript only: give it to `decide` too). Agents that work with SQL need no code, and programs in other languages get their questions asked, as described under Decisions.

## Use it on your own database

```sh
retcon init app.db
```

This adds tables and triggers whose names start with `_retcon_`, and leaves yours alone. On PostgreSQL they are in a schema of their own, `_retcon`, so that migration tools do not take them for yours. Writes from programs that have never heard of Retcon are recorded too, as made by `outside` (on PostgreSQL under their `application_name`, if they have one). `retcon forget app.db --apply` removes every trace.

**PostgreSQL** 16 or newer works the same way. Run `npm ci` first, then give an address instead of a file. `env:DATABASE_URL` keeps the password out of your shell history. Statements use `$1` where SQLite has `?`.

```sh
retcon init env:DATABASE_URL
```

The database user must own the tables (it creates triggers on them), and a repair needs one extra permission, which an administrator grants once:

```sql
GRANT SET ON PARAMETER session_replication_role TO your_user;
```

Other programs keep writing while a repair is worked out. If they change something that matters to it, it is worked out again before anything is made real.

### If the mistake was made before you had Retcon

Then you need a backup from before it, and a log of every statement since. Retcon makes a new database from the two, with a history:

```sh
retcon rebuild new.db --from backup.db --log log.jsonl --now app.db
retcon log new.db                       # find the mistake, and go on as usual
```

It copies the backup, does everything in the log again, and writes down this time what each step read. Then it compares the outcome with your database as it is today. What the log does not explain is listed, and goes into the history as one last step by `not in the log`, so that nothing gets lost. Neither the backup nor your database is touched.

At [a radio station](examples/radio/README.md) an agent that had never seen Retcon did this from the server's own log in under three minutes, while the station stayed on air. It also found a song that had been chosen for somebody else only because the right one was taken.

When you are happy with `new.db`, bring the corrections over. Your programs can keep running:

```sh
retcon transfer new.db --onto app.db            # shows what it would do. --apply makes it real
```

Only values that a repair changed are touched, and only where your database still says what it said when the copy was made. Whatever somebody has changed since is listed and left alone. What was decided in the meantime because of the mistake is not found this way: make the copy again with the log up to today if a lot has happened. On PostgreSQL this needs the permission described above.

PostgreSQL can write such a log itself: `ALTER SYSTEM SET log_statement = 'all'`, in any of its three formats. It names the programs too if `log_line_prefix` has `app=%a`, or in the csv and json formats always. Restore the backup next to your database and give addresses instead of files. Keys that the database made up at random (`gen_random_uuid()`) come out differently when an `INSERT` is done again, so Retcon looks for the row in today's database by everything else in it, and gives it the key it has there. That is a guess, and it can take one row for another when the rest of the row has been changed since. Those then show up in the comparison. In our random tests, made to be hard on this (four programs, 160 transactions within a few hundred milliseconds), half of the runs came out exact and the others had one to twelve rows of about sixty mixed up. Serial numbers are counted along, and were always right. For anything else, write JSON, one object on each line: `{"at": "2026-12-24T18:30", "actor": "Planner", "session": "p1", "sql": "…", "params": []}`, and `{…, "kind": "email", "payload": {…}}` for a message that was sent.

A log that only has the changes works as well, but then nobody can say who had looked at what. You get the sums put right, and no questions.

### Agents

Any agent that speaks MCP gets tools to look, change and send, and does not need to know that Retcon is there. Give each agent its own name:

```json
{ "command": "node", "args": ["retcon/src/cli.js", "mcp", "app.db", "--as", "Dispatcher"] }
```

The tools are `tables`, `look`, `change`, `send`, `history`, `show` and `what_if` for the work, and `open_questions`, `decide` and `letters` for afterwards. An agent sees and answers only the questions that are its own, one at a time, and `repair` is only there with `--allow-repair`. A missing value, a name that is not there or an answer of a hundred thousand characters is a plain message and not a surprise.

Agents that work from a shell can use `look`, `do` and `send` (see `retcon --help`).

### Programs that know nothing about it

With PostgreSQL, any program can come in without being changed. Retcon speaks the same language as the server:

```sh
retcon serve postgres://localhost:5432          # listens on 127.0.0.1:5433
```

Point the program at port 5433 instead of 5432, with the same user, password and database. Every transaction becomes one action, with everything it read. After a repair, a transaction whose reads would have been different comes up as a question, with the old and the new answers next to each other. Transactions that read nothing different are left as they are.

We ran small but nosy programs with these libraries twice, straight to PostgreSQL and through Retcon, and each was told exactly the same both times: psycopg 2 and 3, asyncpg, SQLAlchemy and Django (with migrations and the admin pages) for Python, and node-postgres, postgres.js, Drizzle, Prisma, Kysely, Knex, Sequelize and TypeORM (with the commands that bring the schema up to date) for JavaScript, pgx for Go, JDBC, ActiveRecord, PDO for PHP, and sqlx for Rust. That includes prepared statements, pipelines, cursors, `COPY`, savepoints, `LISTEN` and pools. [Run them yourself](test/clients/run.sh). Commands that create a database of their own, like Django's `test` or `prisma migrate dev`, belong on the real port, because Retcon refuses a database that it was not told to watch.

The name in the history is the program's `application_name`, for example `postgres://…@localhost:5433/db?application_name=Planner/monday`: that is Planner, in a conversation called monday. Without the second part, each connection is a conversation of its own. For ordinary programs, where one transaction has nothing to do with the next, add `--programs web,worker` to any command, also later: then each stands by itself, and you get far fewer questions. With a connection pool this is what you want.

Nobody waits for a client that is thinking. A transaction works on its own snapshot, and when it commits Retcon checks that nothing it read has changed since. If something has, its statements are run once more. With the same answers it goes through. With other answers the client gets PostgreSQL's own error for this, 40001, and should try again, as it would with `SERIALIZABLE`.

A statement that cannot be done over (`random()`, `SKIP LOCKED`, `COPY … FROM`, a procedure) is passed on as it is, and its transaction is written down by what it changed. If somebody else changed what such a transaction had read, it gets 40001 as well. So a program that comes in this way should do what PostgreSQL's manual says of `REPEATABLE READ`: when it gets 40001, start the transaction over.

What programs named with `--programs` only looked at is not written down, because a web page reads a lot and decides little. Add `--looks` to `serve` if yours do decide things by looking. After a repair, the report names everyone who saw something that is different now and did nothing after it.

Tables without a primary key are not watched. A client is told so by a warning when it connects, and `retcon init` lists them.

### Repairing

```sh
retcon log app.db                                                  # what happened
retcon why app.db shift 12                                         # who shaped this row
retcon log app.db --find Pip                                       # everything that mentions Pip
retcon amend app.db 2 '{"species": "merlin"}' --apply --reason "it was a merlin"
retcon status app.db                                               # what is left to do
```

Values are corrected by name, whether they were a parameter, part of the statement, a field in a message or something another program wrote. A name that is not there is refused. A name that stands in more than one place gets a number (`id#2`), and Retcon says which is which. In an `INSERT` of many rows the number is the row, and `night#*` is all of them. If you do not know what a value is called, what it says now does as well: `'{"soy": "sesame"}'`. That also works for a few words in the middle of a longer text. A value without a column's name goes by its place (`$1`, or `?1`). For anything else, give a whole new statement: `'{"sql": "UPDATE …"}'`. In a transaction of several statements a number in front says which one: `'{"2.mg": 3}'`, or `'{"4.sql": "…"}'` for all of the fourth.

**Decisions.** After a repair, `retcon questions` lists the decisions an agent made after seeing something that has changed. Those that mention what changed come first, and the rest can be kept with one command. `retcon decide` takes the answers, and they count at once (`back` undoes them). Start with the oldest: a different answer there can bring back a later question that you had already answered. Or let the agents answer by themselves: `--ask` runs a command of yours that passes the question on to a model: it gets the question as text on its input and prints the answer as JSON (`{"verdict": "keep"}`, `{"verdict": "drop"}` or `{"verdict": "replace", "input": {…}, "reason": "…"}`, and `{"verdict": "hold"}` leaves it for a person). What was done right after it, without looking at anything again, can be answered at the same time: `"later": {"12": {"verdict": "drop"}}`. What nobody did then goes in `"also"`, a list of messages and statements. A program that is not a model finds the question as JSON in `$RETCON_QUESTION`. `retcon questions app.db --ask …` does that for questions that are already waiting. With `--only-related` it is not asked about decisions that mention nothing that changed. In [the museum](examples/museum/README.md) that is 8 questions and not 29, but it relies on a guess: a decision can rest on something without mentioning it.

```sh
retcon amend app.db 2 '{"species": "merlin"}' --ask ./ask-my-model.sh --apply
```

**In the browser.** `retcon studio app.db` shows the same history as a map with a line for each agent. Pick a stop to see what it saw and did, correct a value or take it out, look at what would follow, and make it real. Rows that point at another table are chosen by name, so it says "Ada" and not 1. Open questions, messages to put right and earlier repairs are on the same page. Only this computer can reach it.

**Messages.** What agents `send` is written down first and goes out when you deliver it, so a repair can still correct what has not left yet. A message with an open question waits until that is answered. `retcon letters` lists what did leave and is wrong now. A message that a repair finds should have been sent long ago is on that list too, and not sent by itself: it is late, and may need other words.

```sh
retcon deliver app.db email --with ./send-email.sh                 # one message on stdin each time
retcon letters app.db --with ./say-sorry.sh                        # what was sent and what should have been, on stdin
```

**What was really done.** Some rows say what was done in the world: a dose given, a walk taken. A repair makes them say what should have been done, but it was done all the same. Name such tables once, before or after a repair, and `retcon letters` lists what was done differently as well:

```sh
retcon happened app.db dose walk
```

**Shortening.** `retcon shorten app.db --before 2026-12-01` deletes the record of what happened before then. Your own tables are not touched, and everything after it can still be repaired. It stops early at anything that is still open: a question, a message to put right, or the reason why something you took out might be decided differently if you put it back.

**Second thoughts.** `retcon repairs` lists what was repaired. `retcon back app.db 3 --apply` undoes repair 3 and any after it. Questions that no longer apply close by themselves. If you took back a message by hand and it turns out to have been right after all, it is on the list again.

### Code

[examples/small.js](examples/small.js) is a complete program. Actions are plain functions that do everything through a context:

```js
async makePlan(c, { plant }) {
  const { water_days } = await c.one('SELECT water_days FROM guide WHERE plant = ?', [plant]);
  const by = await c.observe('model', { plant, water_days }, askModel);   // only asked again if the question changed
  await c.exec('INSERT INTO plan VALUES(?, ?, ?)', [plant, water_days, by]);
  c.effect('text message', { to: by, says: `Water the ${plant}…` });      // sent later, once, by dispatch()
}
```

The context has `one` and `query` for reading, `exec` for writing, `observe` for anything from outside such as a model's answer, `effect` for anything that leaves, `now`, `random` and `id` for values that must be the same when it runs again, and `say` to give the action a readable title. Messages are told apart by their `to`. If one action sends several to the same person, pass `{ key }` as the last argument.

```js
const plan = await rc.plan({ remove: [1] });   // or amend, insert, patch, distrust, restore, back
plan.entries;                                  // what happens to each action that was looked at
plan.outside;                                  // what the world was told that is no longer true
await plan.apply({ by: 'me', reason: 'the guide was wrong' });
```

What can be asked of history, one at a time or together:

```js
{ remove: [1] }                                             // it never happened. restore: [1] puts it back
{ amend: { 1: { days: 3 } } }                               // the same action, given something else. Name only what was wrong
{ insert: [{ after: 1, name: 'makePlan', input: { plant: 'ivy' }, actor: 'Planner' }] }
{ patch: { makePlan: betterMakePlan } }                     // there was a bug in the code: all of these again, with the new one
{ distrust: { actor: 'Research agent', since: 1 } }         // nothing from this one, from action 1 on
{ back: 2 }                                                 // undo repair 2 and those after it
```

If the new version of an action fails, its entry says `broke: true` (and `plan.broken` has them all). `apply` does it anyway, so look first.

**Agents in the same program** get a session. What one session sees and does is one conversation:

```js
const vet = await rc.session({ actor: 'Vet', id: 'monday', task: 'Keep the owls well' });
await vet.look('SELECT * FROM owl WHERE id = ?', [7]);
await vet.do('UPDATE owl SET ring = ? WHERE id = ?', ['blue', 7], { note: 'Easier to spot' });
await vet.send('email', { to: 'keeper', text: 'Owl 7 has a blue ring now' });
```

They decide by themselves, so there is no code to run again. After a repair their questions wait in `rc.held()`, each with a `brief`: what was `seen` (`saw`, and `sawBefore` where that is different), the `decision`, and whether it is `related` to what changed. Answer with `rc.decide(id, { verdict: 'keep' })`, `'drop'`, or `{ verdict: 'replace', input: { ring: 'red' } }`. Or answer at once, while the repair is worked out:

```js
import { question } from './retcon/src/words.js';           // the brief as a text that any model understands
await rc.plan({ remove: [1] }, { rethink: async (brief) => JSON.parse(await askModel(question({ brief }))) });
```


## How it works

1. **Recording.** Every action's statements are stored with their answers, along with the rows they changed (before and after), the ids the database made up, and what was sent. Triggers catch everybody else.
2. **Following the difference.** To take action 42 out, Retcon goes back to just before it and walks forward, carrying only the set of rows that differ from what really happened. An action that no differing row could have mattered to is skipped. That is decided from the statement itself: `WHERE id = 7` cares about row 7, its unique values and its foreign keys, and anything too clever to read that way is taken to care about its whole tables.
3. **Looking again.** Any other action has its recorded reads repeated. If the answers are the same, the decision stands, and its writes are applied on top of the new state. If not, it is done again.
4. **Stopping.** When no row differs any more, the rest of history needs no attention.

All of this happens in a copy (SQLite) or in a transaction that is rolled back (PostgreSQL). `apply` then writes just the rows that differ, in one transaction.

### Is that right?

The tests make random histories full of awkward things (triggers, cascades, unique values, failed actions, automatic ids, aggregates, upserts, writes from outside) and change them at random. After every repair the result must equal what you get from a second, much simpler program that runs the whole edited history from the start: every row, every message, every outcome. `npm test` does this about 600 times on SQLite. `npm run test:pg` with `PG_URL` set does the same on PostgreSQL. It also sends random transactions of made-up programs through `retcon serve`, repairs them at random, lets the programs answer the questions from nothing but what the question says, and compares with a database where it all simply happened that way. And it runs repairs while four other programs write at full speed and checks that none of their work is lost. The files `test/found*.test.js` hold the cases that did get past an earlier version, found by agents whose only job was to break it.

### Speed

Measured with `npm run bench` on a 4-core cloud machine. Each action is a small sale: one read, three writes, one message.

| 5,000 actions | SQLite | PostgreSQL |
|---|---|---|
| One action, with nothing watching | 0.03 ms | 0.6 ms |
| One action through Retcon | 0.7 ms | 3.5 ms |
| Working out a repair of the 11th action | 0.4 s | 1.4 s |
| The same by running everything again | 1.3 s | 22.6 s |

That repair had to look at 6 of the 4,990 later actions. With real agents the time that matters is the thinking, and those are exactly the actions nobody has to think about again. The recording cost is real, though: this is made for agents, which take seconds to act, and not for a hot path.

## What it cannot do

* **It only knows what went through it.** (`retcon serve` lets more go through it.) If an agent read something on a web page, or remembered it from another conversation, Retcon cannot tell that it mattered. Agents are asked to look things up in the database for that reason. An outside program's writes are recorded, but not what it read: they are carried over as they were, and put up as a question if they no longer fit.
* **It does not ask about what nobody did.** If an agent looked, saw that all was well and did nothing, there is no decision on record to ask about again. The report names those agents, and that is all.
* **It cannot unsend.** It tells you what to correct.
* **An agent asked again may answer differently** for no better reason than chance. Decisions whose reads did not change are never asked again, and neither is one that you kept, unless something else about what it saw changes.
* **It questions a whole conversation at a time.** Once an agent has seen something that is different now, any later decision in the same session might rest on it. Retcon sorts them by whether they mention what changed, but that is a guess to help you, so it asks about all of them.
* **Recording is in order.** Actions through Retcon run one at a time. Other programs are not held up except briefly, when a repair has lost the race to them three times.
* **Schema changes:** history carries on across new tables and added columns. Dropping, renaming or retyping a column, giving an old column a new default or a new rule (`NOT NULL`, `UNIQUE`, `CHECK`, a foreign key), or changing a trigger, a view or a function, ends the stretch that can be repaired. Earlier actions can still be read.
* **PostgreSQL:** every watched table needs a primary key. Statements that use `random()`, `nextval()` or `SKIP LOCKED`, or that read tables Retcon does not watch, are refused. If a trigger of yours makes up a value with `nextval()`, `clock_timestamp()` or `random()`, an action that is done over gets a new one; `retcon init` names those triggers. Defaults are fine. `TRUNCATE` at the very moment another program writes to the same table can be written down in the wrong order. Writes made with `session_replication_role = replica`, as some copying tools do, are not seen by any trigger, so not by Retcon either. A setting of your own (`app.user`) that was never made and one that was made empty are the same to an action that is done over. Behind `retcon serve`, every transaction runs as `REPEATABLE READ`, whatever it asked for.
* **SQLite:** one computer, one file. While a program has it open, part of the data can be in `app.db-wal`, so back it up with `sqlite3 app.db ".backup copy.db"` and not with `cp`. Search tables that keep their own text and other virtual tables are not watched; an index over a watched table (`content='…'`) is made again after a repair. Changes by other programs less than a second apart are taken for one action. Two rows that are the same in everything, with NULL in their primary key, count as one. Rows that a repair puts back can come out in another order when nobody asked for one. `VACUUM` ends the stretch that can be repaired if you have tables without a primary key, because it gives their rows new numbers. `changes()` is refused; `exec()` reports the same number.
* **History is kept until you say otherwise.** Every action keeps its statements, their answers and the rows it changed, a few hundred bytes for a small one. `retcon shorten` deletes the old part, and what is gone can no longer be repaired.
* **Nobody has reviewed its security.** Do not give it to people or agents you do not trust, and do not point it at a database that matters yet. It is a young prototype, made in two days. Try it on a copy first.

## Related work

The idea of repairing the past selectively is not new, and this project owes a lot to it. [Warp](https://people.csail.mit.edu/nickolai/papers/chandra-warp.pdf) (Chandra et al., SOSP 2011) and Retro (Kim et al., OSDI 2010) did it for web applications and operating systems after a break-in, and [Ancora](https://arxiv.org/abs/2510.07806) does it for today's web applications. [Ultraverse](https://arxiv.org/abs/2211.05327) asks what-if questions of database history. For agents, there is recent work on [recovering from faulty memories](https://arxiv.org/abs/2608.10502) and the [RETRACT-DB](https://github.com/saeidsheikhi/RETRACT-DB) prototype. Rubrik and Eon sell rollback for agent actions that keeps later edits.

What Retcon adds is the agent's side of it: a past decision, by code, a person or a model, is put in question only if what it saw would have been different, and then it is asked again with exactly that difference in front of it.

## Finding your way around

| | |
|---|---|
| `src/repair.js` | working out and applying a repair |
| `src/reads.js` | which rows a statement could have cared about |
| `src/recorder.js` | recording and replaying one action |
| `src/world.js`, `src/pgworld.js` | everything specific to SQLite and PostgreSQL |
| `src/fields.js` | finding values by name, and correcting them |
| `src/scratch.js` | the simple program that checks the clever one |
| `src/rebuild.js` | making a history from a backup and a log |
| `src/gate.js` | speaking PostgreSQL, for programs that know nothing about Retcon |
| `src/cli.js`, `src/mcp.js`, `src/studio.js` | the other ways in |
| `index.html`, `studio/` | the demo page and Studio |
| `examples/rescue` | the recorded rescue |
| `examples/radio` | a repair with only a backup and PostgreSQL's log |
