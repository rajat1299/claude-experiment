package main

import ("context";"fmt";"os";"sync";"time";"errors";"github.com/jackc/pgx/v5";"github.com/jackc/pgx/v5/pgxpool";"github.com/jackc/pgx/v5/pgconn")

func must[T any](v T, e error) T { if e != nil { panic(e) }; return v }
type Boat struct { ID int; Name string; Len *float64; Tags []string; Extra map[string]any; Seen *time.Time }
func main() {
	c := context.Background(); p := must(pgxpool.New(c, os.Args[1])); defer p.Close()
	must(p.Exec(c, "create table boat(id serial primary key,name text unique,len float8,tags text[],extra jsonb,seen timestamptz); create table trip(id bigserial primary key,boat int references boat,crew int)"))
	for i := 0; i < 4; i++ { l := float64(i) + .5; t := time.Unix(int64(i)*1e6, 0).UTC(); var id int; if e := p.QueryRow(c, "insert into boat(name,len,tags,extra,seen) values($1,$2,$3,$4,$5) returning id", fmt.Sprint("b", i), l, []string{"x", "y"}, map[string]any{"i": i}, t).Scan(&id); e != nil { panic(e) }; fmt.Println(id) }
	b := &pgx.Batch{}; for i := 0; i < 5; i++ { b.Queue("insert into trip(boat,crew) values($1,$2) returning id", i%4+1, i) }; b.Queue("select count(*) from trip")
	r := p.SendBatch(c, b); for i := 0; i < 6; i++ { var n int64; if e := r.QueryRow().Scan(&n); e != nil { panic(e) }; fmt.Println("batch", n) }; r.Close()
	e := pgx.BeginFunc(c, p, func(t pgx.Tx) error { must(t.Exec(c, "update boat set len=len*2 where id=$1", 1)); e := pgx.BeginFunc(c, t, func(s pgx.Tx) error { _, e := s.Exec(c, "insert into boat(name) values('b1')"); return e }); var pe *pgconn.PgError; fmt.Println(errors.As(e, &pe) && pe.Code == "23505", pe.ConstraintName); var l float64; t.QueryRow(c, "select len from boat where id=1 for update").Scan(&l); fmt.Println(l); return nil }); fmt.Println(e)
	fmt.Println(must(p.CopyFrom(c, pgx.Identifier{"trip"}, []string{"boat", "crew"}, pgx.CopyFromRows([][]any{{1, 7}, {2, 8}}))))
	rows, _ := p.Query(c, "select * from boat order by id"); for _, x := range must(pgx.CollectRows(rows, pgx.RowToStructByPos[Boat])) { fmt.Println(x.ID, x.Name, *x.Len, x.Tags, x.Extra, x.Seen.UTC()) }
	var w sync.WaitGroup; for i := 0; i < 20; i++ { w.Add(1); go func() { defer w.Done(); must(p.Exec(c, "update boat set len=len+1 where id=2")) }() }; w.Wait()
	var l float64; var n int; p.QueryRow(c, "select len,(select sum(crew) from trip) from boat where id=2").Scan(&l, &n); fmt.Println(l, n)
	rows, _ = p.Query(c, "select id from boat where id = any($1)", pgx.QueryExecModeSimpleProtocol, []int{1, 3}); fmt.Println(must(pgx.CollectRows(rows, pgx.RowTo[int])))
}
