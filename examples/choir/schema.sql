CREATE TABLE concert(id INTEGER PRIMARY KEY, town TEXT NOT NULL, hall TEXT, day TEXT NOT NULL, starts TEXT, note TEXT);
CREATE TABLE train(id INTEGER PRIMARY KEY, day TEXT, from_town TEXT, to_town TEXT, leaves TEXT, arrives TEXT, seats INT);
CREATE TABLE singer(id INTEGER PRIMARY KEY, name TEXT, voice TEXT, note TEXT);
CREATE TABLE host(id INTEGER PRIMARY KEY, name TEXT, town TEXT, beds INT, free_from TEXT, free_until TEXT, note TEXT);
CREATE TABLE trip(id INTEGER PRIMARY KEY, concert_id INT REFERENCES concert(id), train_id INT REFERENCES train(id), why TEXT);
CREATE TABLE stay(singer_id INT, host_id INT, night TEXT, PRIMARY KEY(singer_id, night)) WITHOUT ROWID;
CREATE TABLE poster(concert_id INTEGER PRIMARY KEY, body TEXT);
INSERT INTO singer VALUES(1,'Ada','soprano',NULL),(2,'Bram','bass','allergic to cats'),(3,'Chioma','alto',NULL),(4,'Dov','tenor',NULL),(5,'Elif','soprano','needs a ground floor'),(6,'Finn','bass',NULL);
INSERT INTO host VALUES(1,'Marsh family','Lintown',2,'2027-06-10','2027-06-13','one cat'),(2,'Mrs Okoro','Lintown',2,'2027-06-10','2027-06-20','ground floor'),(3,'Pastor Vell','Lintown',3,'2027-06-11','2027-06-12','two flights of stairs'),(4,'The Hills','Lintown',3,'2027-06-12','2027-06-14','no pets'),
 (5,'Jo and Kim','Ferrow',4,'2027-06-18','2027-06-20','ground floor'),(6,'Mr Tam','Ferrow',2,'2027-06-18','2027-06-19','no pets');
INSERT INTO train VALUES(1,'2027-06-11','Home','Lintown','09:10','12:40',20),(2,'2027-06-12','Home','Lintown','09:10','12:40',8),(3,'2027-06-12','Home','Lintown','15:10','18:40',30),(4,'2027-06-12','Lintown','Home','10:00','13:30',20),(5,'2027-06-13','Lintown','Home','10:00','13:30',20),(6,'2027-06-18','Home','Ferrow','11:00','13:00',20),(7,'2027-06-19','Ferrow','Home','12:00','14:00',20);
