# A week at an animal shelter

The [kitchen](../kitchen/README.md), the [museum](../museum/README.md) and the [choir](../choir/README.md) show what Retcon does, but nobody can say what the right answer would have been. Here one can. Everyone at this shelter follows [written rules](RULES.md), so the same week can be run again with the right weight from the start, and compared row by row. ([week.js](week.js) is the week, and it is one of the tests.)

On Monday Intake writes that Juno weighs 4.2 kg. She weighs 42. By Saturday evening that has made 47 rows and messages wrong, and hardly any of them have anything to do with Juno's weight at first sight:

- She got a small pen. So the next small dog got the next small pen, and the one after that the last, until a small animal ended up in a medium pen and a medium one in a large pen: eleven animals are in the wrong pen.
- A volunteer who can hold 30 kg walked her, so the next one walked Moss.
- A family that can manage 8 kg was invited to meet her. Olive, who should have been theirs, was offered to somebody else.
- Every feed order was 760 g short.
- 17 of the 47 messages that went out were wrong.

## Is the repair right?

Someone who follows the rules to the letter, and knows only what is in the question, is asked again about 61 of the 126 decisions. Afterwards all 47 are right and nothing else has changed: it is, row by row, the week with the right weight.

It was not at first. Pens was asked “these pens are free now, do you still want S2 for Biscuit?” and was not told what Biscuit weighs, because that had not changed. A question now shows the rest of the conversation too, and not only what is different in it.

## Is it any better than a good agent with a backup?

Not here. Ten Claude agents (Sonnet) got the same task, each alone. Five had the backup from Monday morning and an audit log of every statement and message of the week. Five had Retcon. The first six also got the rules. The last four did not, and had to work out from the record how everybody works.

| | Backup and audit log | Retcon |
|---|---|---|
| With the rules | 3 of 3 entirely right, 38 to 52 seconds | 3 of 3 entirely right, 60 to 78 seconds |
| Without them | 2 of 2 right, 54 to 64 seconds (one wrote “42.0 kg” where the shelter writes “42 kg”) | 2 of 2 entirely right, 94 to 96 seconds |

All of the first group did the same clever thing: they wrote a small program that does what everybody at the shelter does, checked that it reproduces the week as it was, and ran it with 42. Most of the second group did that too, to check what Retcon had done.

So if decisions follow rules, and somebody can write those down in twenty lines, do that.

### And when nobody can write the rules down?

That is what Retcon is for, so we tried that too. In a second version of the week everybody also decides by things that are written down nowhere: who gets along with whom, which animal should get a little less. Nobody can work that out from the record. You have to ask the person, with what they would have seen. Four more agents, two on each side, were told to ask as seldom as they could.

| | Backup and audit log | Retcon |
|---|---|---|
| Result | 2 of 2 entirely right | 2 of 2 entirely right |
| Questions asked | 34 and 34 | 71 and 81 |
| Time | 183 and 54 seconds | 134 and 49 seconds |

Another draw, and Retcon was the more tiresome of the two for the people who were asked. What the first two did is worth knowing: from the audit log they wrote a program that runs the week again and only asks somebody whose looks would now have a different answer. That is Retcon, written on the spot for one database. It worked because this audit log is as good as one can be: it has every look as well as every change, in order, with the task each one belonged to. Most have only the changes.

Two things came out of it:

- Retcon asked 71 times about 34 trains of thought, because it asked about each step by itself. Somebody who plans five walks also writes five messages, and was asked six times. Now a question can be answered together with what was done right after it, and the same week takes 34 questions.
- One of the Retcon agents first used `--only-related`, to ask less, found two wrong messages, and started again. That option guesses, and it guessed wrong: with it, eight rows and messages of this week were still not right.

So we changed the first thing and sent four new agents, all with Retcon. For the first two we got the name of the dog wrong in the task ("Rufus" for Juno). One looked, found that Rufus had never weighed 4.2 kg, changed nothing and said so. The other saw that Juno must be meant, and went on. All three that did the repair got the week entirely right:

| | Questions asked | Time |
|---|---|---|
| Worked out the right dog by itself | 34 | 199 seconds |
| | 35 | 152 seconds |
| Used `--only-related`, did not trust the result, and asked again by hand | 55 | 217 seconds |

They are no faster than the ones before. Two of them passed every question on by hand, one at a time. What they found is fixed:

- An open question could show what somebody had seen one correction ago. That happened when an answer took away the pen that a later decision had been given, so that it failed in the meantime.
- `--only-related` left out decisions where one pen was gone and another was free instead, because there were as many as before. It now looks at which ones there are. With that, this week comes out entirely right with 30 questions. It is still a guess, and there are weeks where it is a wrong one.

## What if the shelter had no Retcon that week?

It had a backup and an audit log. That is enough:

```sh
$ retcon rebuild new.db --from monday.db --log week.jsonl --now shelter.db
Made new.db. 273 steps from the log were done again, and are its history now.
Every row is what it is in shelter.db today, so the log explains all of it.

$ retcon amend new.db 1 '{"weight_kg": 42}' --ask ./people --apply
```

Then `retcon transfer new.db --onto shelter.db --apply` puts the 21 rows that differ into the shelter's own database. After the second command `new.db` is, row by row, the week with the right weight, with the same 34 questions. This came out of watching the agents above do it by hand. We then gave a fifteenth agent the backup, the audit log and Retcon's help text. It had the right week in 71 seconds, at the first go, with 34 questions.

## What they all said by themselves

“The record now says that Juno got 210 mg. She was given 30. Tell the vet.”

They were right, and Retcon did not say it. It treated messages as things that have happened, and rows as things that can be corrected. But some rows say what was done. Now you can tell it which:

```sh
$ retcon happened shelter.db dose walk
Rows of dose, walk say what was done in the world. 9 of them say something else now than when it was done: retcon letters shelter.db

$ retcon letters shelter.db
  Was done differently: dose Juno Monday wormer from #3
      animal: Juno
      day: Monday
      drug: wormer
      mg was:       30
         should be: 210
```

That works after a repair as well, because the first version of every action is kept.
