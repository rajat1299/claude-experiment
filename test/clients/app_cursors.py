import sys, psycopg
with psycopg.connect(sys.argv[1], application_name='Counter') as c:
    c.execute("create table boat(id int primary key, len int)"); c.execute("create table total(id int primary key, n int)"); c.commit()
    c.execute("insert into boat values(1,5),(2,7),(3,9)"); c.commit()
    with c.cursor(name='s') as k: k.execute("select len from boat order by id"); n=sum(x[0] for x in k)
    c.execute("insert into total values(1,%s)",(n,)); c.commit()
    with c.cursor(name='h',withhold=True) as k: k.execute("select len from boat order by id"); c.commit(); m=max(x[0] for x in k); 
    c.execute("insert into total values(2,%s)",(m,)); c.commit()
    with c.cursor(name='u') as k:
        k.execute("select * from boat where id=2 for update"); k.fetchone(); c.execute("update boat set len=len+1 where current of u")
    c.commit()
    with c.cursor() as k:
        with k.copy("copy (select len from boat) to stdout") as cp: s=sum(int(r[0]) for r in cp.rows())
    c.execute("insert into total values(3,%s)",(s,)); c.commit()
    c.autocommit=True
    with c.cursor(name='a',withhold=True) as k: k.execute("select len from boat order by id"); m=min(x[0] for x in k)
    c.execute("insert into total values(4,%s)",(m,))
    print(c.execute("select * from total order by id").fetchall())
