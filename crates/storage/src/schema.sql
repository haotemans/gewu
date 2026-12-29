CREATE TABLE IF NOT EXISTS events(
 seq INTEGER PRIMARY KEY,request TEXT UNIQUE NOT NULL,hash TEXT NOT NULL,
 actor TEXT NOT NULL,result TEXT NOT NULL,created INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TABLE IF NOT EXISTS versions(
 id TEXT,rev INTEGER,data TEXT NOT NULL,request TEXT NOT NULL UNIQUE,PRIMARY KEY(id,rev)
);
CREATE TABLE IF NOT EXISTS heads(
 stable_id INTEGER PRIMARY KEY,
 id TEXT UNIQUE NOT NULL,book TEXT NOT NULL,rev INTEGER NOT NULL,archived INTEGER NOT NULL,
 title TEXT NOT NULL,body TEXT NOT NULL,FOREIGN KEY(id,rev) REFERENCES versions(id,rev)
);
CREATE INDEX IF NOT EXISTS by_book ON heads(book,archived);
CREATE TABLE IF NOT EXISTS blobs(digest TEXT PRIMARY KEY,bytes BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY,note TEXT,source TEXT,citation TEXT);
CREATE INDEX IF NOT EXISTS note_links ON links(note);
CREATE INDEX IF NOT EXISTS backlinks ON links(source);
CREATE TABLE IF NOT EXISTS policies(book TEXT PRIMARY KEY,mode TEXT);
CREATE TABLE IF NOT EXISTS proposals(
 id TEXT PRIMARY KEY,book TEXT,action TEXT,reason TEXT,state TEXT,base INTEGER
);
CREATE TABLE IF NOT EXISTS answers(
 id TEXT PRIMARY KEY,quiz TEXT,choice INTEGER,correct INTEGER,book TEXT
);
CREATE INDEX IF NOT EXISTS by_quiz ON answers(quiz);
CREATE TABLE IF NOT EXISTS jobs(
 id TEXT PRIMARY KEY,body TEXT NOT NULL,state TEXT NOT NULL,lease TEXT,created INTEGER DEFAULT(unixepoch())
);
-- Local review checkpoints. Snapshots omit this table, like editor_drafts.
CREATE TABLE IF NOT EXISTS agent_steps(
 job TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
 attempt INTEGER NOT NULL, step TEXT NOT NULL, input_hash TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('running','done','uncertain')),
 output TEXT, started INTEGER NOT NULL DEFAULT(unixepoch()), ended INTEGER,
 PRIMARY KEY(job,attempt)
) WITHOUT ROWID;

CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(id UNINDEXED,title,body,tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS index_new AFTER INSERT ON heads BEGIN
 INSERT INTO search_index(rowid,id,title,body) VALUES(new.rowid,new.id,new.title,new.body);
END;
CREATE TRIGGER IF NOT EXISTS index_edit AFTER UPDATE ON heads BEGIN
 DELETE FROM search_index WHERE rowid=old.rowid;
 INSERT INTO search_index(rowid,id,title,body) VALUES(new.rowid,new.id,new.title,new.body);
END;
CREATE TABLE IF NOT EXISTS sync_base(endpoint TEXT,id TEXT,rev INTEGER NOT NULL,PRIMARY KEY(endpoint,id));
CREATE TABLE IF NOT EXISTS conflicts(proposal TEXT PRIMARY KEY,endpoint TEXT,id TEXT,base INTEGER,incoming TEXT,local_rev INTEGER,resolved INTEGER);
CREATE TABLE IF NOT EXISTS verdicts(proposal TEXT PRIMARY KEY,original TEXT);
CREATE TABLE IF NOT EXISTS replica_ids(local TEXT PRIMARY KEY,origin TEXT NOT NULL);

-- Derived from active Markdown heads. Keep unresolved references for future notes.
CREATE TABLE IF NOT EXISTS note_names(
 id TEXT PRIMARY KEY REFERENCES heads(id), book TEXT NOT NULL, name TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS by_name ON note_names(book,name);
CREATE TABLE IF NOT EXISTS wiki_refs(
 source TEXT REFERENCES note_names(id) ON DELETE CASCADE, pos INTEGER,
 target TEXT NOT NULL, heading TEXT, PRIMARY KEY(source,pos)
);
CREATE INDEX IF NOT EXISTS by_target ON wiki_refs(target);

CREATE TABLE IF NOT EXISTS settings(scope TEXT PRIMARY KEY,config TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS annotations(id TEXT PRIMARY KEY,doc TEXT,rev INTEGER,part INTEGER,quote TEXT,comment TEXT, FOREIGN KEY(doc,rev) REFERENCES versions(id,rev));
CREATE INDEX IF NOT EXISTS annotation_doc ON annotations(doc);
CREATE TABLE IF NOT EXISTS extracted(doc TEXT REFERENCES heads(id),part INTEGER,label TEXT,body TEXT,metadata TEXT,PRIMARY KEY(doc,part));
CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(doc UNINDEXED,part UNINDEXED,body,tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS add_passage AFTER INSERT ON extracted BEGIN
 INSERT INTO passages(rowid,doc,part,body) VALUES(new.rowid,new.doc,new.part,new.body);
END;
CREATE TRIGGER IF NOT EXISTS drop_passage AFTER DELETE ON extracted BEGIN
 DELETE FROM passages WHERE rowid=old.rowid;
END;
CREATE TABLE IF NOT EXISTS vault_base(id TEXT PRIMARY KEY,digest TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS memories(book TEXT,name TEXT,body TEXT,PRIMARY KEY(book,name));
CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,parent TEXT,source TEXT,context TEXT,used INTEGER);
CREATE INDEX IF NOT EXISTS reply_to ON conversations(parent);
CREATE TABLE IF NOT EXISTS vectors(doc TEXT,rev INTEGER,part INTEGER,model TEXT,embedding TEXT,PRIMARY KEY(doc,part,model));
CREATE TABLE IF NOT EXISTS activities(id TEXT PRIMARY KEY,book TEXT,source TEXT,rev INTEGER,topic TEXT,requires TEXT,data TEXT);
CREATE INDEX IF NOT EXISTS topic_index ON activities(book,topic);
CREATE TABLE IF NOT EXISTS skills(book TEXT,topic TEXT,total INTEGER,earned INTEGER,streak INTEGER,due INTEGER,PRIMARY KEY(book,topic));
CREATE TABLE IF NOT EXISTS responses(id TEXT PRIMARY KEY,activity TEXT,body TEXT,correct INTEGER,created INTEGER DEFAULT(unixepoch()));
-- Learning paths need response identity, recency and grades, never answer bodies.
CREATE INDEX IF NOT EXISTS responses_by_activity ON responses(activity,id,created,correct);
CREATE TABLE IF NOT EXISTS skills_log(id TEXT PRIMARY KEY,book TEXT,topic TEXT,correct INTEGER,created INTEGER);
CREATE TABLE IF NOT EXISTS activity_drafts(id TEXT PRIMARY KEY,book TEXT,data TEXT,state TEXT);
-- The Chat stays readable as Markdown. Its interactive projection has no
-- answer keys. Only the checklist changes after generation.
CREATE TABLE IF NOT EXISTS study_packs(
 id TEXT PRIMARY KEY REFERENCES heads(id), book TEXT NOT NULL, data TEXT NOT NULL,
 evidence_digest TEXT NOT NULL, checked TEXT NOT NULL DEFAULT '[]', revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS study_questions(
 id TEXT PRIMARY KEY, pack TEXT NOT NULL REFERENCES study_packs(id)
);
CREATE INDEX IF NOT EXISTS skills_time ON skills_log(created);
-- Keep causal IDs, never prior memory values. Empty name denotes workspace or book settings.
CREATE TABLE IF NOT EXISTS preference_changes(scope TEXT,name TEXT,request TEXT,PRIMARY KEY(scope,name,request));

-- Private editor checkpoints never update heads, search, or the event log.
CREATE TABLE IF NOT EXISTS editor_drafts(
 slot TEXT PRIMARY KEY,doc TEXT NOT NULL,rev INTEGER NOT NULL,
 generation INTEGER NOT NULL,body TEXT NOT NULL,updated INTEGER NOT NULL,
 FOREIGN KEY(doc,rev) REFERENCES versions(id,rev)
);

-- Bound each claim to one provider call (600 s timeout plus safety margin).
CREATE TABLE IF NOT EXISTS job_deadlines(
 job TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 lease TEXT NOT NULL,expires INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS job_claimed AFTER UPDATE OF lease,state ON jobs
WHEN NEW.state='running' AND NEW.lease IS NOT NULL BEGIN
 INSERT INTO job_deadlines(job,lease,expires) VALUES(NEW.id,NEW.lease,unixepoch()+900)
 ON CONFLICT(job) DO UPDATE SET lease=excluded.lease,expires=excluded.expires;
END;
CREATE TRIGGER IF NOT EXISTS job_released AFTER UPDATE OF state ON jobs
WHEN NEW.state!='running' BEGIN
 DELETE FROM job_deadlines WHERE job=NEW.id;
END;
