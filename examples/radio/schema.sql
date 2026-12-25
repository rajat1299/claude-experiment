CREATE TABLE person(name text PRIMARY KEY, job text NOT NULL, languages text NOT NULL, here_from time NOT NULL, here_until time NOT NULL, about text);
CREATE TABLE guest(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL UNIQUE, speaks text NOT NULL, english text NOT NULL, story text NOT NULL, arrives time NOT NULL, leaves time NOT NULL, added_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE studio(name text PRIMARY KEY, seats int NOT NULL, about text);
CREATE TABLE slot(id serial PRIMARY KEY, starts time NOT NULL, ends time NOT NULL, studio text NOT NULL REFERENCES studio, guest uuid REFERENCES guest, title text NOT NULL, interpreter text REFERENCES person, plan text);
CREATE TABLE script(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slot int NOT NULL REFERENCES slot, part text NOT NULL, words text NOT NULL, written_by text NOT NULL);
CREATE TABLE music(id serial PRIMARY KEY, title text NOT NULL, artist text NOT NULL, language text, mood text, minutes numeric(4,1) NOT NULL);
CREATE TABLE playlist(slot int NOT NULL REFERENCES slot, place int NOT NULL, song int NOT NULL REFERENCES music, PRIMARY KEY(slot, place));
CREATE TABLE message(id serial PRIMARY KEY, sent_at timestamptz NOT NULL DEFAULT now(), sender text NOT NULL, recipient text NOT NULL, words text NOT NULL);
CREATE TABLE on_air(id int PRIMARY KEY, playing text, since timestamptz);
CREATE TABLE listeners(at timestamptz PRIMARY KEY DEFAULT now(), n int NOT NULL);
INSERT INTO on_air VALUES(1,'news',now());
INSERT INTO studio VALUES('Loft',4,'warm sound, one flight of stairs'),('Cellar',6,'big enough for a band, no windows'),('Booth',2,'only for two, right next to the desk');
INSERT INTO person VALUES
('Marisol','interpreter','Spanish, English','10:00','16:00','likes to talk with a guest for ten minutes before they go on'),
('Tomé','interpreter','Portuguese, French, English','12:00','20:00','needs the questions in writing an hour ahead'),
('Aino','interpreter','Finnish, Estonian, English','09:00','14:00',null),
('Wendell','host','English','09:00','20:00','wants his opening lines written out, with how to say good day in the guest''s language'),
('Priya','host','English, Hindi, Gujarati','13:00','20:00','writes her own lines, but wants three good questions'),
('Oskar','sound','English, German','09:00','20:00','sets up the studio 30 minutes ahead');
INSERT INTO music(title,artist,language,mood,minutes) VALUES
('Barco de papel','Lucía Arce','Spanish','quiet',3.5),('La última sardina','Los Faroles','Spanish','cheerful',2.8),('Noche de sal','Lucía Arce','Spanish','sad',4.1),
('Rede vazia','Coro da Ria','Portuguese','sad',3.9),('Moliceiro','Teresa Vidal','Portuguese','cheerful',3.1),('Maré baixa','Teresa Vidal','Portuguese','quiet',4.0),
('Järven yli','Aallot','Finnish','quiet',3.7),('Kala nousee','Aallot','Finnish','cheerful',2.9),
('Harbour lights','The Moorings','English','quiet',3.3),('Two left boots','The Moorings','English','cheerful',2.6),('Slate and rain','Hetty Cole','English','sad',4.4),
('Monsoon bicycle','Asha & the Tins','Gujarati','cheerful',3.0),('Low tide','Kite Club',null,'quiet',5.2),('Gulls','Kite Club',null,'cheerful',2.2);
