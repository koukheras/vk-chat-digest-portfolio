import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export const legacySchema = `CREATE TABLE vk_chat_messages (
  peer_id INTEGER NOT NULL, conversation_message_id INTEGER NOT NULL,
  event_id TEXT, date INTEGER, from_id INTEGER, text TEXT,
  attachments_json TEXT, reply_json TEXT, fwd_json TEXT,
  PRIMARY KEY(peer_id, conversation_message_id)
);`;
export const migration = readFileSync(new URL('../../cloudflare/001-manual-digest.sql', import.meta.url), 'utf8');
export function sqliteD1(path=':memory:', migrated=true) {
  const sql = new DatabaseSync(path);
  sql.exec(legacySchema);
  if (migrated) sql.exec(migration);
  const queries = [];
  const db = {
    prepare(query) {
      queries.push(query);
      const statement = sql.prepare(query); let args=[];
      const handle = {
        bind(...values) {args=values; return handle;},
        async first(column) {const row=statement.get(...args); return column ? row?.[column] ?? null : row ?? null;},
        async all() {return {success:true,results:statement.all(...args),meta:{}};},
        async run() {
          if (/\bRETURNING\b/i.test(query)) {const results=statement.all(...args);return {success:true,results,meta:{changes:results.length}};}
          const r=statement.run(...args);return {success:true,results:[],meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};
        }
      }; return handle;
    },
    async batch(statements) {
      sql.exec('BEGIN');
      try {const results=[];for(const s of statements)results.push(await s.run());sql.exec('COMMIT');return results;}
      catch(e) {sql.exec('ROLLBACK');throw e;}
    },
    withSession(mode) {if(mode!=='first-primary')throw new Error('Expected primary session');return db;}
  };
  const seed=sql.prepare('INSERT INTO vk_chat_messages VALUES(?,?,?,?,?,?,?,?,?)');
  const insert=(cmid, overrides={})=>{
    const m={peer:__RUNTIME_CHAT_001__,cmid,date:1792458000+cmid,author:__RUNTIME_PRIVATEID_001__,text:`fixture ${cmid}`,attachments:'[]',reply:'null',fwd:'[]',...overrides};
    seed.run(m.peer,m.cmid,'fixture:'+m.cmid,m.date,m.author,m.text,m.attachments,m.reply,m.fwd);
  };
  const rows=()=>sql.prepare('SELECT * FROM vk_chat_messages ORDER BY peer_id,conversation_message_id').all();
  return {sql,db,queries,insert,rows};
}
