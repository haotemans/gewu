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
