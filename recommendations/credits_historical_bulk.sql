-- Transaction-local, SECURITY INVOKER. Historical public metadata only.
CREATE OR REPLACE FUNCTION pg_temp.b3_credits_historical_v1(payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $b3credits$
DECLARE
    snap jsonb := payload->'snapshot';
    sid text := snap->>'id';
    source_time timestamptz := (snap->>'source_at')::timestamptz;
    pending jsonb;
    new_people bigint[];
    new_observations bigint[];
    revision_value bigint;
    pending_count integer;
    published_count integer;
BEGIN
    INSERT INTO public.recommendations_creditsstate(id,revision) VALUES(1,0) ON CONFLICT(id) DO NOTHING;
    SELECT revision INTO revision_value FROM public.recommendations_creditsstate WHERE id=1 FOR UPDATE;
    IF EXISTS(SELECT 1 FROM public.recommendations_creditssnapshot s
        WHERE s.snapshot_version=snap->>'snapshot_version' AND s.mapping_version=snap->>'mapping_version'
        AND s.alias_version=snap->>'alias_version' AND
        ((to_jsonb(s)-'source_at') IS DISTINCT FROM (snap-'source_at') OR s.source_at IS DISTINCT FROM source_time)) THEN
        RAISE EXCEPTION 'CREDITS_SNAPSHOT_CONFLICT';
    END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'observations') r(data)
        JOIN public.recommendations_creditsobservation o ON o.snapshot_id=sid
            AND o.bangumi_id=(r.data->>'bangumi_id')::integer AND o.kind=r.data->>'kind'
        WHERE o.fingerprint IS DISTINCT FROM r.data->>'fingerprint' OR o.coverage IS DISTINCT FROM r.data->>'coverage'
            OR o.diagnostics IS DISTINCT FROM r.data->'diagnostics') THEN
        RAISE EXCEPTION 'CREDITS_OBSERVATION_CONFLICT';
    END IF;
    SELECT COALESCE(jsonb_agg(r.data),'[]'::jsonb) INTO pending
        FROM jsonb_array_elements(payload->'observations') r(data)
        WHERE NOT EXISTS(SELECT 1 FROM public.recommendations_creditsobservation o WHERE o.snapshot_id=sid
            AND o.bangumi_id=(r.data->>'bangumi_id')::integer AND o.kind=r.data->>'kind');
    pending_count := jsonb_array_length(pending);
    IF pending_count=0 THEN
        RETURN jsonb_build_object('changed',false,'revision',revision_value,'published',0,'quarantined',0,
            'replayed',jsonb_array_length(payload->'observations'));
    END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(pending) r(data)
        JOIN public.recommendations_creditshead h ON h.bangumi_id=(r.data->>'bangumi_id')::integer AND h.kind=r.data->>'kind'
        JOIN public.recommendations_creditsobservation o ON o.id=h.last_attempt_id
        JOIN public.recommendations_creditssnapshot s ON s.id=o.snapshot_id WHERE s.source_at>source_time) THEN
        RAISE EXCEPTION 'CREDITS_NEWER_SOURCE';
    END IF;
    INSERT INTO public.recommendations_creditssnapshot(id,snapshot_version,source_at,source_reference,archive_sha256,member_hashes,mapping_version,alias_version)
        VALUES(sid,snap->>'snapshot_version',source_time,snap->>'source_reference',snap->>'archive_sha256',snap->'member_hashes',snap->>'mapping_version',snap->>'alias_version')
        ON CONFLICT DO NOTHING;
    IF NOT EXISTS(SELECT 1 FROM public.recommendations_creditssnapshot s WHERE s.id=sid
        AND (to_jsonb(s)-'source_at')=(snap-'source_at') AND s.source_at=source_time) THEN
        RAISE EXCEPTION 'CREDITS_SNAPSHOT_CONFLICT';
    END IF;
    INSERT INTO public.recommendations_creditssubject(snapshot_id,bangumi_id,subject_type,name,nsfw,source_revision)
        SELECT sid,(r->>'bangumi_id')::integer,(r->>'subject_type')::integer,r->>'name',(r->>'nsfw')::boolean,r->>'source_revision'
        FROM jsonb_array_elements(payload->'subjects') r ON CONFLICT(snapshot_id,bangumi_id) DO NOTHING;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'subjects') r
        JOIN public.recommendations_creditssubject s ON s.snapshot_id=sid AND s.bangumi_id=(r->>'bangumi_id')::integer
        WHERE (to_jsonb(s)-'id'-'snapshot_id') IS DISTINCT FROM (r-'names')) THEN
        RAISE EXCEPTION 'CREDITS_SUBJECT_CONFLICT';
    END IF;
    WITH inserted AS (
        INSERT INTO public.recommendations_creditsperson(snapshot_id,person_id,person_type,name,careers,alias_status,alias_issues,source_revision)
        SELECT sid,(r->>'person_id')::integer,(r->>'person_type')::integer,r->>'name',r->'careers',r->>'alias_status',r->'alias_issues',r->>'source_revision'
        FROM jsonb_array_elements(payload->'persons') r ON CONFLICT(snapshot_id,person_id) DO NOTHING RETURNING id)
        SELECT COALESCE(array_agg(id),'{}'::bigint[]) INTO new_people FROM inserted;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'persons') r
        JOIN public.recommendations_creditsperson p ON p.snapshot_id=sid AND p.person_id=(r->>'person_id')::integer
        WHERE (to_jsonb(p)-'id'-'snapshot_id') IS DISTINCT FROM (r-'names')) THEN
        RAISE EXCEPTION 'CREDITS_PERSON_CONFLICT';
    END IF;
    INSERT INTO public.recommendations_creditscharacter(snapshot_id,character_id,name,entity_role,source_revision)
        SELECT sid,(r->>'character_id')::integer,r->>'name',(r->>'entity_role')::integer,r->>'source_revision'
        FROM jsonb_array_elements(payload->'characters') r ON CONFLICT(snapshot_id,character_id) DO NOTHING;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'characters') r
        JOIN public.recommendations_creditscharacter c ON c.snapshot_id=sid AND c.character_id=(r->>'character_id')::integer
        WHERE (to_jsonb(c)-'id'-'snapshot_id') IS DISTINCT FROM (r-'names')) THEN
        RAISE EXCEPTION 'CREDITS_CHARACTER_CONFLICT';
    END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'aliases') r(data)
        JOIN public.recommendations_creditsperson p ON p.snapshot_id=sid AND p.person_id=(r.data->>'person_id')::integer
        LEFT JOIN public.recommendations_creditsalias a ON a.person_id=p.id
        WHERE NOT(p.id=ANY(new_people)) GROUP BY r.data
        HAVING COALESCE(jsonb_agg(jsonb_build_array(a.name,a.search_key) ORDER BY a.name COLLATE "C",a.search_key COLLATE "C")
            FILTER(WHERE a.id IS NOT NULL),'[]'::jsonb) IS DISTINCT FROM r.data->'pairs') THEN
        RAISE EXCEPTION 'CREDITS_ALIAS_CONFLICT';
    END IF;
    INSERT INTO public.recommendations_creditsalias(person_id,name,search_key)
        SELECT p.id,pair->>0,pair->>1 FROM jsonb_array_elements(payload->'aliases') r
        JOIN public.recommendations_creditsperson p ON p.snapshot_id=sid AND p.person_id=(r->>'person_id')::integer
        CROSS JOIN LATERAL jsonb_array_elements(r->'pairs') pair WHERE p.id=ANY(new_people);
    WITH inserted AS (
        INSERT INTO public.recommendations_creditsobservation(snapshot_id,bangumi_id,kind,coverage,fingerprint,diagnostics,observed_at)
        SELECT sid,(r->>'bangumi_id')::integer,r->>'kind',r->>'coverage',r->>'fingerprint',r->'diagnostics',clock_timestamp()
        FROM jsonb_array_elements(pending) r RETURNING id)
        SELECT array_agg(id) INTO new_observations FROM inserted;
    INSERT INTO public.recommendations_creditsassertion(observation_id,person_id,character_id,source_person_id,source_character_id,source_code,
        role_type,source_order,source_note,source_eligible,review_reasons,annotation_warnings)
        SELECT o.id,p.id,c.id,(f->>'source_person_id')::integer,(f->>'source_character_id')::integer,(f->>'source_code')::integer,
            (f->>'role_type')::integer,(f->>'source_order')::integer,f->>'source_note',(f->>'source_eligible')::boolean,f->'review_reasons',f->'annotation_warnings'
        FROM jsonb_array_elements(payload->'assertions') f
        JOIN public.recommendations_creditsobservation o ON o.id=ANY(new_observations)
            AND o.bangumi_id=(f->>'bangumi_id')::integer AND o.kind=f->>'kind'
        LEFT JOIN public.recommendations_creditsperson p ON p.snapshot_id=sid AND p.person_id=(f->>'source_person_id')::integer
        LEFT JOIN public.recommendations_creditscharacter c ON c.snapshot_id=sid AND c.character_id=(f->>'source_character_id')::integer;
    INSERT INTO public.recommendations_creditshead(bangumi_id,kind,current_id,last_attempt_id)
        SELECT bangumi_id,kind,CASE WHEN coverage IN ('observed','empty_observed') THEN id ELSE NULL END,id
        FROM public.recommendations_creditsobservation WHERE id=ANY(new_observations)
        ON CONFLICT(bangumi_id,kind) DO UPDATE SET last_attempt_id=EXCLUDED.last_attempt_id,
            current_id=COALESCE(EXCLUDED.current_id,public.recommendations_creditshead.current_id);
    INSERT INTO public.recommendations_creatorworkpublication(kind,person_id,bangumi_id,observation_id,published_at,baseline)
        SELECT fact.kind,fact.person_id,fact.bangumi_id,fact.observation_id,clock_timestamp(),true FROM (
            SELECT DISTINCT o.kind,a.source_person_id person_id,o.bangumi_id,o.id observation_id
            FROM public.recommendations_creditsobservation o JOIN public.recommendations_creditsassertion a ON a.observation_id=o.id
            JOIN public.recommendations_creditsperson p ON p.id=a.person_id AND p.snapshot_id=o.snapshot_id AND p.person_id=a.source_person_id
            LEFT JOIN public.recommendations_creditscharacter c ON c.id=a.character_id
            WHERE o.id=ANY(new_observations) AND o.coverage='observed' AND a.source_eligible AND
                ((o.kind='studio' AND p.person_type=2 AND a.source_code=67) OR
                 (o.kind='voice_actor' AND p.person_type=1 AND a.source_code=0 AND c.snapshot_id=o.snapshot_id AND c.character_id=a.source_character_id))
        ) fact ON CONFLICT(kind,person_id,bangumi_id) DO NOTHING;
    SELECT count(*) INTO published_count FROM public.recommendations_creditsobservation
        WHERE id=ANY(new_observations) AND coverage IN ('observed','empty_observed');
    UPDATE public.recommendations_creditsstate SET revision=revision+1 WHERE id=1 RETURNING revision INTO revision_value;
    RETURN jsonb_build_object('changed',true,'revision',revision_value,'published',published_count,
        'quarantined',pending_count-published_count,'replayed',jsonb_array_length(payload->'observations')-pending_count);
END;
$b3credits$;
