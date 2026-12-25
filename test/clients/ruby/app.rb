require 'active_record'; require 'pg'
ActiveRecord::Base.establish_connection(ARGV[0]); ActiveRecord::Migration.verbose=false
class M1 < ActiveRecord::Migration[7.1]; def change; create_table(:boats){|t| t.string :name,null:false; t.decimal :len,precision:8,scale:2; t.jsonb :extra,default:{}; t.string :tags,array:true; t.integer :lock_version,default:0; t.timestamps}; add_index :boats,:name,unique:true; create_table(:trips){|t| t.references :boat,foreign_key:true; t.integer :crew}; end; end
M1.new.migrate(:up)
class Boat < ActiveRecord::Base; has_many :trips, dependent: :destroy; validates :name, uniqueness: true, on: :update; end
class Trip < ActiveRecord::Base; belongs_to :boat; end
6.times{|i| b=Boat.create!(name:"b#{i}",len:i+0.5,extra:{n:i},tags:['a',i.to_s]); 3.times{|j| b.trips.create!(crew:j)}}
Boat.transaction{ b=Boat.lock.find(1); b.update!(len:9); begin; Boat.transaction(requires_new:true){Boat.create!(name:'b1')}; rescue ActiveRecord::RecordNotUnique=>e; puts e.class; end }
x=Boat.find(2); y=Boat.find(2); x.update!(len:1); begin; y.update!(len:2); rescue ActiveRecord::StaleObjectError=>e; puts e.class; end
Boat.upsert_all([{name:'b1',len:50},{name:'n',len:51}],unique_by: :name); p Trip.insert_all([{boat_id:1,crew:9}]).rows
Boat.find(3).destroy; p Boat.includes(:trips).order(:id).map{|b|[b.id,b.name,b.len.to_s,b.extra,b.tags,b.trips.map(&:crew)]}; p Boat.joins(:trips).group(:name).order(:name).sum(:crew); s=0; Trip.find_each(batch_size:4){|t| s+=t.crew}; p s
p ActiveRecord::Base.connection.tables.sort; Trip.where(boat_id:1).in_batches.update_all('crew=crew+1'); p Trip.sum(:crew)
Boat.uncached{ p Boat.where("extra->>'n' = ?", '4').pluck(:name)}; p ActiveRecord::SchemaDumper.dump(ActiveRecord::Base.connection_pool, StringIO.new).string.lines.grep(/create_table|create_schema/)
