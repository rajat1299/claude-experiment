import java.sql.*; import java.util.*;
public class A { public static void main(String[] a) throws Exception {
  String u="jdbc:"+a[0].replaceFirst("//[^@]*@","//").replaceFirst("^postgres:","postgresql:"); String[] w=a[0].replaceFirst(".*//([^@]*)@.*","$1").split(":");
  Properties p=new Properties(); p.put("user",w[0]); p.put("password",w[1]); p.put("ApplicationName","jdbc");
  try(Connection c=DriverManager.getConnection(u,p)){ Statement s=c.createStatement();
    s.execute("create table boat(id serial primary key,name text unique,len numeric(8,2),seen timestamptz,tags text[])"); s.execute("create table trip(id bigserial primary key,boat int references boat,crew int)");
    PreparedStatement i=c.prepareStatement("insert into boat(name,len,seen,tags) values(?,?,?,?)",Statement.RETURN_GENERATED_KEYS);
    for(int n=0;n<8;n++){ i.setString(1,"b"+n); i.setBigDecimal(2,new java.math.BigDecimal(n+".25")); i.setTimestamp(3,new Timestamp(n*1000000L)); i.setArray(4,c.createArrayOf("text",new String[]{"q",null})); i.executeUpdate(); ResultSet k=i.getGeneratedKeys(); k.next(); System.out.println(k.getInt(1)); }
    c.setAutoCommit(false); PreparedStatement b=c.prepareStatement("insert into trip(boat,crew) values(?,?)"); for(int n=0;n<200;n++){b.setInt(1,n%8+1);b.setInt(2,n);b.addBatch();} System.out.println(b.executeBatch().length); c.commit();
    Savepoint sp=c.setSavepoint(); try{s.executeUpdate("insert into boat(name) values('b1')");}catch(SQLException e){System.out.println(e.getSQLState());} c.rollback(sp); s.executeUpdate("update boat set len=0 where id=1"); c.commit();
    Statement f=c.createStatement(); f.setFetchSize(50); ResultSet r=f.executeQuery("select crew from trip order by id"); int t=0,m=0; while(r.next()){t+=r.getInt(1);m++; if(m==60){Statement z=c.createStatement(); z.executeUpdate("update boat set len=77 where id=2");}} System.out.println(m+" "+t); c.commit(); c.setAutoCommit(true);
    ResultSet x=s.executeQuery("select id,name,len,seen,tags from boat order by id"); while(x.next()) System.out.println(x.getInt(1)+x.getString(2)+x.getBigDecimal(3)+x.getTimestamp(4).getTime()+x.getArray(5));
    ResultSet d=c.getMetaData().getTables(null,"public","%",new String[]{"TABLE"}); while(d.next()) System.out.println(d.getString("TABLE_NAME"));
    org.postgresql.copy.CopyManager cm=c.unwrap(org.postgresql.PGConnection.class).getCopyAPI(); System.out.println(cm.copyIn("copy trip(boat,crew) from stdin csv",new java.io.StringReader("1,5\n2,6\n")));
    c.setTransactionIsolation(Connection.TRANSACTION_SERIALIZABLE); c.setAutoCommit(false); s.executeUpdate("update boat set name='z' where id=8"); c.commit(); c.setReadOnly(true); try{s.executeUpdate("delete from trip");}catch(SQLException e){System.out.println(e.getSQLState());} c.rollback();
  } } }
