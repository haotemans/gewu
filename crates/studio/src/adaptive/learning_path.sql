WITH RECURSIVE path(topic) AS (
    VALUES(?2) UNION
    SELECT a.requires FROM activities a JOIN path p ON a.topic=p.topic
    JOIN heads h ON h.id=a.source AND h.rev=a.rev AND h.book=a.book AND NOT h.archived
    WHERE a.book=?1 AND a.requires IS NOT NULL
), items AS MATERIALIZED (
    SELECT a.id,a.topic,a.requires,
        (h.id IS NOT NULL) AS valid,coalesce(s.streak,0) AS streak,s.due
    FROM activities a JOIN path p ON p.topic=a.topic
    JOIN heads b ON b.id=a.book AND NOT b.archived
    LEFT JOIN heads h ON h.id=a.source AND h.rev=a.rev AND h.book=a.book AND NOT h.archived
    LEFT JOIN skills s ON s.book=a.book AND s.topic=a.topic
    WHERE a.book=?1
), totals AS (
    -- Keep full historical evidence totals without ranking or materializing
    -- individual answers. Both scalar scans use the activity covering index.
    SELECT a.topic,
        sum((SELECT count(*) FROM responses r WHERE r.activity=a.id)) AS total,
        sum((SELECT sum(r.correct) FROM responses r WHERE r.activity=a.id)) AS earned
    FROM items a
    WHERE a.valid
    GROUP BY a.topic
), candidates AS MATERIALIZED (
    SELECT a.topic,r.activity,r.id,r.correct,
        coalesce(l.created,r.created*1000) AS stamp
    FROM items a
    JOIN responses r ON r.id IN (
        SELECT q.id
        FROM responses q
        LEFT JOIN skills_log t ON t.id=q.id AND t.book=?1 AND t.topic=a.topic
        WHERE a.valid AND q.activity=a.id
        ORDER BY coalesce(t.created,q.created*1000) DESC,q.id DESC
        LIMIT 2
    )
    LEFT JOIN skills_log l ON l.id=r.id AND l.book=?1 AND l.topic=a.topic
), ranked AS (
    -- A question's third response cannot be among the topic's latest two.
    -- The latest response of each question stays available for unresolved
    -- mistakes, with the same relative recency including UUID tie breaks.
    SELECT topic,activity,id,correct,
        row_number() OVER (PARTITION BY topic ORDER BY stamp DESC,id DESC) AS position,
        row_number() OVER (PARTITION BY activity ORDER BY stamp DESC,id DESC) AS question_position
    FROM candidates
)
SELECT a.topic,a.id,a.requires,a.valid,a.streak,a.due,
    r.id,r.correct,r.position,r.question_position,t.total,t.earned
FROM items a
LEFT JOIN ranked r ON r.activity=a.id AND (r.position<=2 OR r.question_position=1)
LEFT JOIN totals t ON t.topic=a.topic;
