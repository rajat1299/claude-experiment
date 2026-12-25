# Radio Kestrel, harbour festival day

Radio Kestrel is a small station. On festival day it is on air from 10:00 to 20:00 and talks to people who live from the sea.
Everything that is planned is in the station's PostgreSQL database. `./db YourName "SQL"` runs a statement, `./db YourName` reads several from standard input. `./db YourName "\d"` shows the tables.

Tables: person (who works here, when, and what they need), studio, guest (who comes, what they speak, their story, when they are there), slot (what is on when), script (written words for a slot), music, playlist, message (writing a row here sends it to that person right away; nobody can take it back), on_air and listeners (a program looks after those).

How we do things:
- A guest whose English is not good enough gets an interpreter who speaks their language and is in the house for the whole slot. If nobody can, plan it so that it works anyway, and say how in `plan`.
- An interview is 20 or 30 minutes. A studio needs 10 minutes between two slots. A person can only be in one place at a time.
- Guests feel welcome when the first thing they hear is in their own language, and when the music around them comes from home.
- Always look things up in the database right before you decide. Somebody may have changed something.
