use sqlx::{postgres::PgPoolOptions,Row,Acquire,types::Json};use futures::TryStreamExt;
#[tokio::main] async fn main()->Result<(),sqlx::Error>{let p=PgPoolOptions::new().max_connections(4).connect(&std::env::args().nth(1).unwrap()).await?;
sqlx::raw_sql("create table boat(id serial primary key,name text unique,len float8,j jsonb,tags text[]);create table trip(id serial primary key,boat int references boat,crew int)").execute(&p).await?;
for i in 0..4i32{let r:(i32,Json<Vec<i32>>)=sqlx::query_as("insert into boat(name,len,j,tags) values($1,$2,$3,$4) returning id,j").bind(format!("b{i}")).bind(i as f64).bind(Json(vec![i])).bind(vec!["a".to_string()]).fetch_one(&p).await?;println!("{:?}",r.0);}
let mut t=p.begin().await?;sqlx::query("update boat set len=9 where id=$1").bind(1).execute(&mut *t).await?;{let mut s=t.begin().await?;let e=sqlx::query("insert into boat(name) values('b1')").execute(&mut *s).await.unwrap_err();println!("{:?}",e.as_database_error().unwrap().code());s.rollback().await?;}t.commit().await?;
{let mut t=p.begin().await?;sqlx::query("delete from boat").execute(&mut *t).await?;}
sqlx::query("insert into trip(boat,crew) select * from unnest($1::int[],$2::int[])").bind(vec![1,2,3]).bind(vec![4,5,6]).execute(&p).await?;
let mut s=sqlx::query("select id,name,len from boat order by id").fetch(&p);while let Some(r)=s.try_next().await?{println!("{} {} {}",r.get::<i32,_>(0),r.get::<String,_>(1),r.get::<f64,_>(2));}
let v=futures::future::join_all((0..20).map(|_|sqlx::query("update trip set crew=crew+1 where id=1").execute(&p))).await;println!("{}",v.iter().filter(|x|x.is_ok()).count());let n:i64=sqlx::query_scalar("select sum(crew) from trip").fetch_one(&p).await?;println!("{n}");Ok(())}
