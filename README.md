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

You need Node 22.16 or newer. SQLite is built in, so there is nothing to install.

```sh
git clone https://github.com/rajat1299/claude-experiment retcon && cd retcon
node src/cli.js demo shop.db       # a small shop with a mistake in its past
node src/cli.js studio shop.db     # look around in the browser
```

Every command shows what would happen and changes nothing until you add `--apply`.

```sh
node src/cli.js log shop.db
node src/cli.js undo shop.db 65
node src/cli.js undo shop.db 65 --apply
node src/cli.js letters shop.db    # what went out that is now wrong
```

## Use it on your own database

```sh
node src/cli.js init app.db
```

This adds tables and triggers whose names start with `_retcon_`, and leaves yours alone. Writes from programs that have never heard of Retcon are recorded too, as made by `outside`.

**PostgreSQL** 16 or newer works the same way. Run `npm ci` first, then give an address instead of a file. `env:DATABASE_URL` keeps the password out of your shell history.

```sh
node src/cli.js init env:DATABASE_URL
```

The database user must own the tables (it creates triggers on them), and a repair needs one extra permission, which an administrator grants once:

```sql
GRANT SET ON PARAMETER session_replication_role TO your_user;
```

Other programs keep writing while a repair is worked out. If they change something that matters to it, it is worked out again before anything is made real.

### Agents

Any agent that speaks MCP gets tools to look, change and send, and does not need to know that Retcon is there. Give each agent its own name:

```json
{ "command": "node", "args": ["retcon/src/cli.js", "mcp", "app.db", "--as", "Dispatcher"] }
```

Agents that work from a shell can use `look`, `do` and `send` (see `--help`). After a repair, `questions` lists the decisions that have to be made again, with everything the agent saw then and would see now, and `decide` takes the answer. With `--ask "your command"` Retcon asks by itself while it works out the repair.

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

```js
const plan = await rc.plan({ remove: [1] });   // or amend, insert, patch, distrust, restore
plan.entries;                                  // what happens to each action that was looked at
plan.outside;                                  // what the world was told that is no longer true
await plan.apply({ by: 'me', reason: 'the guide was wrong' });
```

A repair is itself recorded, and `restore` puts a removed action back.

## How it works

1. **Recording.** Every action's statements are stored with their answers, along with the rows they changed (before and after), the ids the database made up, and what was sent. Triggers catch everybody else.
2. **Following the difference.** To take action 42 out, Retcon goes back to just before it and walks forward, carrying only the set of rows that differ from what really happened. An action that no differing row could have mattered to is skipped. That is decided from the statement itself: `WHERE id = 7` cares about row 7, its unique values and its foreign keys, and anything too clever to read that way is taken to care about its whole tables.
3. **Looking again.** Any other action has its recorded reads repeated. If the answers are the same, the decision stands, and its writes are applied on top of the new state. If not, it is done again.
4. **Stopping.** When no row differs any more, the rest of history needs no attention.

All of this happens in a copy (SQLite) or in a transaction that is rolled back (PostgreSQL). `apply` then writes just the rows that differ, in one transaction.

### Is that right?

The tests make random histories full of awkward things (triggers, cascades, unique values, failed actions, automatic ids, aggregates, upserts, writes from outside) and change them at random. After every repair the result must equal what you get from a second, much simpler program that runs the whole edited history from the start: every row, every message, every outcome. `npm test` does this about 600 times on SQLite. With `PG_URL` set it does the same on PostgreSQL, and also runs repairs while four other programs write at full speed and checks that none of their work is lost.

### Speed

Measured with `npm run bench` on a 4-core cloud machine. Each action is a small sale: one read, three writes, one message.

| | SQLite, 5,000 actions | PostgreSQL, 2,000 actions |
|---|---|---|
| One action, with nothing watching | 0.03 ms | 0.6 ms |
| One action through Retcon | 0.6 ms | 4.3 ms |
| Working out a repair of the 11th action | 0.3 s | 0.5 s |
| The same by running everything again | 1.0 s | 7.3 s |

That repair had to look at 6 of the 4,990 later actions on SQLite, and 1 of 1,990 on PostgreSQL. With real agents the time that matters is the thinking, and those are exactly the actions nobody has to think about again. The recording cost is real, though: this is made for agents, which take seconds to act, and not for a hot path.

## What it cannot do

* **It only knows what went through it.** If an agent read something on a web page, or remembered it from another conversation, Retcon cannot tell that it mattered. Agents are asked to look things up in the database for that reason. An outside program's writes are recorded, but not what it read: they are carried over as they were, and put up as a question if they no longer fit.
* **It cannot unsend.** It tells you what to correct.
* **An agent asked again may answer differently** for no better reason than chance. Decisions whose reads did not change are never asked again, which keeps this small.
* **Recording is in order.** Actions through Retcon run one at a time. Other programs are not held up except briefly, when a repair has lost the race to them three times.
* **Changing the schema** is supported between repairs (`migrate` in code), but an action from before the change is replayed against today's tables.
* PostgreSQL: every watched table needs a primary key, and statements that use `random()`, `nextval()` or read tables Retcon does not watch are refused. SQLite: one computer, one file.
* History is kept forever for now. There is no pruning.
* This is a young prototype, made in two days. Try it on a copy first.

## Related work

The idea of repairing the past selectively is not new, and this project owes a lot to it. [Warp](https://people.csail.mit.edu/nickolai/papers/chandra-warp.pdf) (Chandra et al., SOSP 2011) and Retro (Kim et al., OSDI 2010) did it for web applications and operating systems after a break-in, and [Ancora](https://arxiv.org/abs/2510.07806) does it for today's web applications. [Ultraverse](https://arxiv.org/abs/2211.05327) asks what-if questions of database history. For agents, there is recent work on [recovering from faulty memories](https://arxiv.org/abs/2608.10502) and the [RETRACT-DB](https://github.com/saeidsheikhi/RETRACT-DB) prototype. Rubrik and Eon sell rollback for agent actions that keeps later edits.

What Retcon adds is the agent's side of it: a past decision, by a person or a model, is put in question only if what it saw would have been different, and then it is asked again with exactly that difference in front of it.

## Finding your way around

| | |
|---|---|
| `src/repair.js` | working out and applying a repair |
| `src/reads.js` | which rows a statement could have cared about |
| `src/recorder.js` | recording and replaying one action |
| `src/world.js`, `src/pgworld.js` | everything specific to SQLite and PostgreSQL |
| `src/scratch.js` | the simple program that checks the clever one |
| `src/cli.js`, `src/mcp.js`, `src/studio.js` | the three ways in |
| `index.html`, `studio/` | the demo page and Studio |
| `examples/rescue` | the recorded rescue |
