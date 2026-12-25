import {pgTable,serial,text,integer,jsonb,uuid,varchar} from 'drizzle-orm/pg-core';import {relations} from 'drizzle-orm';
export const boat=pgTable('boat',{id:serial().primaryKey(),name:text().notNull().unique(),tags:text().array(),extra:jsonb()});
export const trip=pgTable('trip',{id:serial().primaryKey(),boatId:integer('boat_id').references(()=>boat.id,{onDelete:'cascade'}),crew:integer()});
export const boatR=relations(boat,({many})=>({trips:many(trip)}));export const tripR=relations(trip,({one})=>({boat:one(boat,{fields:[trip.boatId],references:[boat.id]})}));
