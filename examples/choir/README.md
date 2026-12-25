# A choir on tour

The third real run, on 25 December 2026. The [kitchen](../kitchen/README.md) and the [museum](../museum/README.md) were repaired with a person at the wheel. This time an agent had to find out by itself that something was wrong, and put it right by itself. And messages had really gone out.

A choir sings in Lintown on Saturday, and in Ferrow a week later. The secretary wrote *Friday 11 June* into the database. Then three Claude agents (Sonnet) worked at the same time, with [schema.sql](schema.sql) in SQLite and the commands `retcon look`, `do` and `send`:

| Who | What they did |
|---|---|
| Travel | four trains, and an email to each of the six singers |
| Beds | twelve nights with host families: nobody with an allergy near a cat, a ground floor for Elif. An email to each of the five families |
| Posters | two posters, and two orders for the print shop |

The eleven emails were delivered. The print orders were still waiting.

## One mail, one agent

A fourth agent got the [hall's mail](mail-from-hall.txt), “we are glad to have you on SATURDAY”, and `retcon --help`. It was told to make the plan right, and that this tool can correct a mistake at the place where it was made. How, it had to find out. It looked around, found where the mistake had come in, and corrected it there:

```sh
retcon amend choir.db 1 '{"2027-06-11": "2027-06-12", "Friday": "Saturday"}' --apply
```

17 decisions came up again. Retcon sorted 13 as having to do with it and 4 as not: exactly the poster, the print order and the two host families of the other concert. The agent answered all of them in a minute, most by correcting a few words:

- Two other trains. The one on Saturday morning has eight seats left, which is enough.
- The beds a day later. Two singers moved from Pastor Vell to another family. (He is free until the 12th, so they could have stayed. The agent said that it was not sure of this, and why it chose the safe way.)
- The poster and its order. The order had not left yet, so the print shop will never know.

What was left for people is the list that no backup and no rollback could have given them: nine emails that had already gone out and were wrong, with what each should have said. The two families in Ferrow need not hear anything.

One thing it had to think of by itself: the new family had never been told that anyone was coming. Retcon asks again about decisions that were made. It cannot ask about one that nobody ever had to make.

## What it changed in Retcon

- One agent had been curious and read Retcon's own tables. After the repair their contents had changed as well, of course, and it was shown pages of that. Retcon's own notes no longer count as something a decision rests on.
- The same correction can answer several questions at once: `retcon decide choir.db 30 31 32 '{"Friday": "Saturday"}'`. It had to give the same answer six times.
- All three agents wondered whether `send` had sent anything. It now says what makes the message go out.
- The report says “the same difference as #26” and not the same two lines thirteen times.
