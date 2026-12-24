-- A mountain rescue. One person is missing; ten agents share this database.
CREATE TABLE report(id INTEGER PRIMARY KEY, heard_at TEXT NOT NULL, source TEXT NOT NULL, says TEXT NOT NULL, place TEXT, trust TEXT NOT NULL);
CREATE TABLE sector(id TEXT PRIMARY KEY, name TEXT NOT NULL, ground TEXT NOT NULL, access TEXT NOT NULL, hazard TEXT NOT NULL DEFAULT 'unknown', priority INTEGER, reason TEXT);
CREATE TABLE team(id TEXT PRIMARY KEY, name TEXT NOT NULL, skill TEXT NOT NULL, people INTEGER NOT NULL, sector TEXT REFERENCES sector(id), orders TEXT);
CREATE TABLE weather(hour TEXT PRIMARY KEY, wind_kmh INTEGER, temp_c INTEGER, snow_cm INTEGER, light TEXT);
CREATE TABLE kit(id TEXT PRIMARY KEY, item TEXT NOT NULL, have INTEGER NOT NULL, packed_for TEXT, note TEXT);
CREATE TABLE volunteer(id INTEGER PRIMARY KEY, name TEXT NOT NULL, awake_hours INTEGER NOT NULL, can TEXT NOT NULL, shift TEXT);
CREATE TABLE radio(id TEXT PRIMARY KEY, battery INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'unchecked', given_to TEXT);
CREATE TABLE drone_flight(id INTEGER PRIMARY KEY, sector TEXT REFERENCES sector(id), start_hour TEXT, plan TEXT);
CREATE TABLE briefing(id INTEGER PRIMARY KEY, topic TEXT NOT NULL, text TEXT NOT NULL);
INSERT INTO sector(id,name,ground,access) VALUES
 ('raven','Raven Ridge','exposed rock above 2,100 m, wind-scoured','ridge path from the east hut, 3 h on foot'),
 ('mill','Mill Gully','steep wooded ravine with a frozen stream','forest road to the footbridge, 40 min on foot'),
 ('tarn','Upper Tarn','open bowl around a small lake','summer track, 2 h on foot'),
 ('quarry','Old Quarry','stepped slate faces, two mine entrances','paved road, 10 min on foot');
INSERT INTO team(id,name,skill,people) VALUES('a','Alder','rope and rock',5),('b','Birch','dogs, good in woodland',4),('c','Cedar','general search on foot',8);
INSERT INTO weather VALUES('18:00',20,-3,0,'dusk'),('20:00',35,-6,1,'dark'),('22:00',55,-9,4,'dark'),('00:00',70,-12,9,'dark'),('02:00',60,-13,6,'dark'),('04:00',40,-12,2,'dark'),('06:00',20,-10,0,'dark'),('08:00',10,-8,0,'light');
INSERT INTO kit(id,item,have) VALUES('rope','60 m rope set',3),('ice','ice screws and crampons, sets',12),('bag','casualty bag with heat packs',2),('sled','mountain rescue sled',1),('wade','wading suits',4),('saw','folding saw',3),('goggles','wind goggles',10),('stove','stove and hot drinks',2);
INSERT INTO volunteer(name,awake_hours,can) VALUES('Anouk',4,'driving'),('Bram',15,'rope work'),('Celine',6,'cooking'),('Davi',12,'driving'),('Esra',3,'first aid'),('Finn',9,'radio'),('Gita',14,'first aid'),('Hal',2,'dog handling');
INSERT INTO radio(id,battery) VALUES('r1',92),('r2',15),('r3',78),('r4',41),('r5',100),('r6',8);
INSERT INTO report(heard_at,source,says,place,trust) VALUES
 ('16:10','sister','Mara Lind, 34, set out alone at 09:00 for a day walk. Red jacket, light gloves, no sleeping bag. Asthma, carries an inhaler.',NULL,'high'),
 ('16:40','hut warden','Did not sign in at the east hut. She had asked about both the ridge path and the woodland path in the morning.',NULL,'medium');
