BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.ev(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95960000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.actor(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub',pg_temp.ev(n)::text,true);
END
$$;
INSERT INTO organizations(id,name) VALUES (pg_temp.ev(1),'Local group'),(pg_temp.ev(2),'Another group');
INSERT INTO institutions(id,organization_id,name,academic_time_zone)
  SELECT pg_temp.ev(n),pg_temp.ev(CASE WHEN n=5 THEN 2 ELSE 1 END),'Campus '||n,
    CASE WHEN n=5 THEN 'Australia/Sydney' WHEN n<>6 THEN 'Asia/Kolkata' END FROM generate_series(3,6) n;
INSERT INTO departments(id,institution_id,name)
  SELECT pg_temp.ev(40+n),pg_temp.ev(n),'Dept '||n FROM generate_series(3,5) n;
INSERT INTO users(id,name,role,institution_id,organization_id,is_active)
  SELECT pg_temp.ev(n),'Actor '||n,r,pg_temp.ev(site),
    CASE WHEN n<>18 THEN pg_temp.ev(CASE WHEN n=17 OR site=5 THEN 2 ELSE 1 END) END,n<>20
  FROM (VALUES (10,'STUDENT',3),(11,'STUDENT',3),(12,'INSTITUTION_ADMIN',3),(13,'FACULTY',3),
       (14,'INSTITUTION_ADMIN',4),(15,'INSTITUTION_ADMIN',5),(16,'ORG_ADMIN',NULL),(17,'ORG_ADMIN',3),(18,'SUPER_ADMIN',NULL),
       (19,'FACULTY',3),(20,'INSTITUTION_ADMIN',3),(21,'PARENT',3),(22,'HOD',3),(23,'PROGRAM_HEAD',3),(24,'FACULTY',6)) t(n,r,site);
INSERT INTO students(id,institution_id) SELECT pg_temp.ev(n),pg_temp.ev(3) FROM generate_series(10,11) n;
INSERT INTO events(id,created_by,institution_id,title,description,event_date)
  VALUES(pg_temp.ev(30),pg_temp.ev(13),pg_temp.ev(3),'Legacy','{"description":"Workshop","staff_coord_phone":"private-token","organizer":"private-token"}','2096-02-11T10:00'),
        (pg_temp.ev(31),pg_temp.ev(14),pg_temp.ev(4),'Other branch','{"student_coord":"private-token"}','2096-02-11T10:00'),
        (pg_temp.ev(32),pg_temp.ev(15),pg_temp.ev(5),'Other organization','Outside','2096-02-11T10:00');
INSERT INTO event_registrations(id,event_id,user_id)
  SELECT pg_temp.ev(n),pg_temp.ev(30),pg_temp.ev(11) FROM generate_series(50,51) n;
CREATE FUNCTION pg_temp.change(op text,n integer,p jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT event_change(jsonb_build_object('action',op,'request',pg_temp.ev(n))||p)
$$;
CREATE FUNCTION pg_temp.details() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('title','Open evening','description','A public outline','institution_id',pg_temp.ev(3),
    'capacity',1,'venue','Town Hall','department_id',pg_temp.ev(43),'tags',jsonb_build_array('Campus'),'event_date','2096-04-05T16:30')
$$;
CREATE FUNCTION pg_temp.edit(op text,n int,v int,p jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.change(op,n,jsonb_build_object('version',v,'id',current_setting('test.activity'))||p)
$$;
CREATE FUNCTION pg_temp.current_card() RETURNS jsonb LANGUAGE sql AS $$
  SELECT event_board(current_setting('test.activity')::uuid)#>'{events,0}'
$$;
CREATE FUNCTION pg_temp.reserve(n int,v int DEFAULT 1) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.edit('register',n,v)
$$;
CREATE FUNCTION pg_temp.leave_event(n int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.change('withdraw',n,jsonb_build_object('id',current_setting('test.activity'),'ticket',current_setting('test.ticket')))
$$;
SELECT is(skillarc_private.event_instant('2096-04-01T02:30','Australia/Sydney'),NULL,'no ambiguous autumn reservation');
SELECT is(skillarc_private.event_instant('2096-10-07T02:30','Australia/Sydney'),NULL,'no skipped spring time');
SELECT is(skillarc_private.event_instant('2096-10-07T03:30','Australia/Sydney'),'2096-10-06 16:30+00'::timestamptz,'valid time after clock shift');
SELECT is(skillarc_private.event_text(' {"description": {}}'),'','no arbitrary metadata as description');
SELECT is(skillarc_private.event_text('{"incomplete":'),'','no malformed metadata');
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT event_board()','42501',NULL,'direct anonymous reads refused');
SELECT throws_ok($$SELECT event_change('{}')$$,'42501',NULL,'direct anonymous writes refused');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is(jsonb_array_length(event_board()->'events'),1,'one campus visible');
SELECT is(event_board()#>>'{events,0,description}','Workshop','legacy public text available');
SELECT ok(position('private-token' IN event_board()::text)=0,'contacts are withheld');
SELECT is(event_board()#>>'{events,0,registered}','1','legacy duplicates occupy a single seat');
SELECT is(event_board()#>>'{events,0,can_register}','false','no invented capacity');
SELECT throws_ok('SELECT description FROM events','42501',NULL,'raw contacts not readable');
SELECT throws_ok('SELECT user_id FROM event_registrations','42501',NULL,'no raw identity list');
SELECT throws_ok('SELECT * FROM skillarc_private.event_changes','42501',NULL,'no read of change arguments');
SELECT throws_ok($$INSERT INTO event_registrations(event_id,user_id) VALUES(pg_temp.ev(30),pg_temp.ev(10))$$,
  '42501',NULL,'no direct booking');
SELECT throws_ok('DELETE FROM event_registrations','42501',NULL,'no direct removal');
SELECT throws_ok($$SELECT pg_temp.change('create',60,pg_temp.details())$$,'42501',NULL,'student cannot schedule');
SELECT throws_ok($$SELECT pg_temp.change('register',61,jsonb_build_object('id',pg_temp.ev(30),'version',1))$$,
  '23505',NULL,'legacy event requires capacity review');
SELECT pg_temp.actor(11);
SELECT is(event_board()#>>'{events,0,ticket}',pg_temp.ev(50)::text,'stable legacy booking identity');
SELECT lives_ok($$SELECT pg_temp.change('withdraw',62,jsonb_build_object('id',pg_temp.ev(30),'ticket',pg_temp.ev(50)))$$,'release legacy reservation');
SELECT is(event_board()#>>'{events,0,registered}','0','all duplicates released');
SELECT is((SELECT count(id) FROM event_registrations WHERE withdrawn_at IS NOT NULL),2::bigint,'retain both records');

SELECT pg_temp.actor(24);
SELECT throws_ok($$SELECT pg_temp.change('create',63,(pg_temp.details()-'department_id')||jsonb_build_object('institution_id',pg_temp.ev(6)))$$,
  '23514',NULL,'time zone required');
SELECT pg_temp.actor(13);
SELECT throws_ok($$SELECT pg_temp.change('create',64,pg_temp.details()||jsonb_build_object('department_id',pg_temp.ev(44)))$$,
  '23514',NULL,'unrelated department refused');
SELECT throws_ok($$SELECT pg_temp.change('create',64,pg_temp.details()||'{"capacity":0}')$$,'23514',NULL,'zero seats invalid');
SELECT throws_ok($$SELECT pg_temp.change('create',64,pg_temp.details()||'{"tags":[""]}')$$,'23514',NULL,'empty tag invalid');
SELECT throws_ok($$SELECT pg_temp.change('create',64,pg_temp.details()||'{"created_by":null}')$$,'23514',NULL,'creator not supplied');
SELECT set_config('test.activity',pg_temp.change('create',65,pg_temp.details())->>'id',true);
SELECT is(pg_temp.change('create',65,pg_temp.details())->>'id',current_setting('test.activity'),'creation retry returns same event');
SELECT throws_ok($$SELECT pg_temp.change('create',65,pg_temp.details()||'{"title":"Changed"}')$$,'23505',NULL,'request body bound to receipt');
SELECT is(pg_temp.current_card()->>'can_manage','true','creator may edit');
SELECT is(pg_temp.current_card()->>'department','Dept 3','local department label');
SELECT is(pg_temp.current_card()->>'registered','0','no initial bookings');
SELECT is(pg_temp.current_card()->>'zone','Asia/Kolkata','campus clock');
SELECT throws_ok('DELETE FROM events','42501',NULL,'no permanent deletion');
SELECT throws_ok($$UPDATE events SET capacity=99$$,'42501',NULL,'no unversioned seats');
SELECT throws_ok($$UPDATE events SET title='  ' WHERE id=current_setting('test.activity')::uuid$$,'23514',NULL,'invalid title refused directly');

SELECT pg_temp.actor(19);
UPDATE events SET title='Denied' WHERE id=current_setting('test.activity')::uuid;
SELECT is(pg_temp.current_card()->>'title','Open evening','colleague cannot rename directly');
SELECT throws_ok($$SELECT pg_temp.edit('close',66,1)$$,'42501',NULL,'colleague cannot close');
SELECT pg_temp.actor(22);
SELECT throws_ok($$SELECT event_roster(current_setting('test.activity')::uuid)$$,'42501',NULL,'head does not inherit organizer rights');
SELECT pg_temp.actor(23);
SELECT throws_ok($$SELECT pg_temp.edit('cancel',67,1)$$,'42501',NULL,'program head cannot cancel a colleague event');
SELECT pg_temp.actor(14);
SELECT is(pg_temp.current_card(),NULL,'no other campus records');
SELECT throws_ok($$SELECT pg_temp.edit('open',67,1)$$,'P0002',NULL,'no cross-campus editing');
SELECT pg_temp.actor(20);
SELECT is(event_board(),NULL,'inactive administrator denied');
SELECT throws_ok($$SELECT pg_temp.edit('close',68,1)$$,'42501',NULL,'inactive writes denied');
SELECT pg_temp.actor(17);
SELECT is(pg_temp.current_card(),NULL,'organization ownership outranks stale campus field');
SELECT is((SELECT count(id) FROM events),1::bigint,'no direct access through stale campus');
SELECT pg_temp.actor(16);
SELECT is(pg_temp.current_card()->>'can_manage','true','owned campus editing');
SELECT is(jsonb_array_length(event_board()->'events'),3,'both owned campuses visible');
SELECT ok(position('private-token' IN event_board()::text)=0,'no accidental nested contact details');
SELECT throws_ok($$SELECT pg_temp.reserve(69)$$,'42501',NULL,'management alone does not confer attendance');
SELECT throws_ok($$SELECT pg_temp.edit('edit',70,1,pg_temp.details()||jsonb_build_object('institution_id',pg_temp.ev(4)))$$,
  '42501',NULL,'no transfer to another owned campus');

SELECT pg_temp.actor(10);
SELECT throws_ok($$SELECT pg_temp.edit('register',71,1,jsonb_build_object('user_id',pg_temp.ev(11)))$$,
  '23514',NULL,'no booking for another person');
SELECT set_config('test.ticket',pg_temp.reserve(72)->>'ticket',true);
SELECT is(pg_temp.reserve(72)->>'ticket',current_setting('test.ticket'),'replay matches original receipt');
SELECT throws_ok('SELECT pg_temp.reserve(73)','23505',NULL,'one seat per user');
SELECT is(pg_temp.current_card()->>'ticket',current_setting('test.ticket'),'participant sees own ticket');
SELECT is(pg_temp.current_card()->>'registered','1','single occupied seat');
SELECT is((SELECT count(id) FROM event_registrations),1::bigint,'only current user rows');
SELECT throws_ok($$SELECT event_roster(current_setting('test.activity')::uuid)$$,'42501',NULL,'booking is not roster access');
SELECT pg_temp.actor(21);
SELECT is(pg_temp.current_card()->>'ticket',NULL,'ticket not shared');
SELECT is(pg_temp.current_card()->>'can_register','false','full shown on board');
SELECT is((SELECT count(id) FROM event_registrations),0::bigint,'parent does not inherit a ticket');
SELECT throws_ok('SELECT pg_temp.reserve(74)','23505',NULL,'full event denied');
SELECT throws_ok('SELECT pg_temp.leave_event(75)','23505',NULL,'cannot release another user booking');
SELECT is(pg_temp.current_card()->>'registered','1','denied withdrawal leaves seat intact');
SELECT pg_temp.actor(12);
SELECT is(event_roster(current_setting('test.activity')::uuid)#>>'{participants,0,name}','Actor 10','campus administrators see participant names');
SELECT is((SELECT count(id) FROM event_registrations),0::bigint,'raw registration identifiers unavailable to administrator');
SELECT is(pg_temp.edit('close',76,1)->>'state','CLOSED','close without cancelling');
SELECT is(pg_temp.edit('close',76,1)->>'state','CLOSED','exact retry does not close twice');
SELECT throws_ok($$SELECT pg_temp.edit('cancel',77,1)$$,'23505',NULL,'no stale cancellation');
SELECT pg_temp.actor(10);
SELECT is(pg_temp.leave_event(78)->>'withdrawn','true','withdraw from closed event');
SELECT is(pg_temp.current_card()->>'state','CLOSED','no automatic opening');
SELECT is(pg_temp.current_card()->>'registered','0','seat released');
SELECT throws_ok('SELECT pg_temp.reserve(79,2)','23505',NULL,'capacity does not override manual closure');
SELECT pg_temp.actor(13);
SELECT is(pg_temp.edit('open',80,2)->>'state','OPEN','creator reopens');
SELECT is(pg_temp.current_card()->>'revision','3','state changes advance revision exactly once');
SELECT pg_temp.actor(10);
SELECT throws_ok('SELECT pg_temp.reserve(81,1)','23505',NULL,'old event terms refused');
SELECT isnt(pg_temp.reserve(82,3)->>'ticket',current_setting('test.ticket'),'new reservation is distinct');
SELECT throws_ok('SELECT pg_temp.leave_event(83)','23505',NULL,'old ticket cannot withdraw again');
SELECT is(pg_temp.leave_event(78)->>'withdrawn','true','retry of old withdrawal returns its receipt');
SELECT is(pg_temp.current_card()->>'registered','1','retry has no effect on new ticket');
SELECT set_config('test.ticket',pg_temp.current_card()->>'ticket',true);
SELECT pg_temp.actor(18);
SELECT is(jsonb_array_length(event_board()->'events'),4,'global administrator sees all sites');
SELECT is(event_roster(current_setting('test.activity')::uuid)#>>'{participants,0,name}','Actor 10','global administrator roster view');
SELECT is(pg_temp.edit('cancel',84,3)->>'state','CANCELLED','explicit cancellation');
SELECT throws_ok($$SELECT pg_temp.edit('open',85,4)$$,'23505',NULL,'cancellation cannot reopen directly');
SELECT pg_temp.actor(10);
SELECT is(pg_temp.leave_event(86)->>'withdrawn','true','withdraw from cancelled event');
SELECT is(pg_temp.current_card()->>'state','CANCELLED','withdrawal does not reopen cancellation');
SELECT pg_temp.actor(13);
SELECT is(pg_temp.edit('restore',87,4)->>'state','CLOSED','restore to closed');
UPDATE events SET title='Updated' WHERE id=current_setting('test.activity')::uuid;
SELECT is(pg_temp.current_card()->>'revision','6','scoped direct rename also advances version');
SELECT throws_ok($$SELECT pg_temp.edit('open',88,5)$$,'23505',NULL,'direct edit invalidates stale action');
SELECT is((SELECT count(id) FROM event_registrations),0::bigint,'organizer has no direct access to registrations');
SELECT is(event_roster(current_setting('test.activity')::uuid)->'participants','[]'::jsonb,'withdrawn people absent from list');

RESET ROLE;
SELECT is((SELECT count(*) FROM event_registrations WHERE event_id=current_setting('test.activity')::uuid
  AND confirmed_at IS NOT NULL AND withdrawn_at IS NOT NULL),2::bigint,'both withdrawn reservations retained');
SELECT is((SELECT count(*) FROM skillarc_private.event_changes WHERE event_id=current_setting('test.activity')::uuid),
  9::bigint,'one receipt per accepted command without retries');
SELECT is((SELECT created_by FROM events WHERE id=current_setting('test.activity')::uuid),pg_temp.ev(13),'creator unchanged');

INSERT INTO storage.buckets(id,name,public) VALUES('event-images','event-images',false) ON CONFLICT(id) DO UPDATE SET public=false;
SELECT set_config('test.image','verified/'||pg_temp.ev(3)||'/'||current_setting('test.activity')||'/'||pg_temp.ev(90)||'.webp',true);
INSERT INTO storage.objects(bucket_id,name) VALUES ('event-images',current_setting('test.image'));
CREATE FUNCTION pg_temp.link_image(n int,v int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT set_event_media(pg_temp.ev(n),current_setting('test.activity')::uuid,v,'cover',current_setting('test.image'),'Example',NULL)
$$;
CREATE FUNCTION pg_temp.get_image(n int) RETURNS text LANGUAGE sql AS $$
  SELECT event_media_path(pg_temp.ev(n),current_setting('test.activity')::uuid,current_setting('test.photo')::uuid)
$$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(13);
SELECT throws_ok('SELECT pg_temp.link_image(13,6)','42501',NULL,'even creator cannot skip re-encoding service');
SELECT is((SELECT count(*) FROM storage.objects WHERE bucket_id='event-images'),0::bigint,'no raw storage listing');
SELECT throws_ok($$INSERT INTO storage.objects(bucket_id,name) VALUES('event-images','bypass.png')$$,
  '42501',NULL,'no direct media uploads');
SET LOCAL ROLE service_role;
SELECT throws_ok('SELECT pg_temp.link_image(19,6)','42501',NULL,'service rejects colleague changes too');
SELECT throws_ok('SELECT pg_temp.link_image(13,5)','40001',NULL,'stale media edit denied');
SELECT set_config('test.photo',pg_temp.link_image(13,6)->>'id',true);
SELECT is(pg_temp.get_image(10),current_setting('test.image'),'current campus viewer');
SELECT is(pg_temp.get_image(16),current_setting('test.image'),'organization viewer');
SELECT is(pg_temp.get_image(15),NULL,'other campus cannot access media');
SELECT is(pg_temp.get_image(20),NULL,'inactive employee denied');
RESET ROLE;
UPDATE storage.buckets SET public=true WHERE id='event-images';
SELECT is(pg_temp.get_image(10),NULL,'withhold if storage visibility changes');
UPDATE storage.buckets SET public=false WHERE id='event-images';
UPDATE users SET is_active=false WHERE id=pg_temp.ev(13);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(13);
SELECT throws_ok($$SELECT pg_temp.change('create',65,pg_temp.details())$$,'42501',NULL,'old receipt confers no rights after revocation');
SELECT throws_ok($$SELECT event_roster(current_setting('test.activity')::uuid)$$,'P0002',NULL,'inactive organizer cannot inspect roster');
SELECT pg_temp.actor(10);
SELECT is(pg_temp.current_card()#>>'{photos,0,id}',current_setting('test.photo'),'ordinary users see photo identity');
SELECT ok(position('verified/' IN pg_temp.current_card()::text)=0,'storage location never serialized');
SELECT throws_ok('SELECT pg_temp.get_image(10)','42501',NULL,'no actor override by viewer');
SET LOCAL ROLE service_role;
SELECT is(pg_temp.get_image(13),NULL,'inactive organizer cannot read photos');
SELECT is(set_event_media(pg_temp.ev(12),current_setting('test.activity')::uuid,7,NULL,NULL,NULL,current_setting('test.photo')::uuid)
  ->>'revision','8','administrator may unlink attachment');
SELECT is(pg_temp.get_image(10),NULL,'removal revokes viewing');
RESET ROLE;
SELECT is((SELECT count(*) FROM skillarc_private.event_photos WHERE removed_by=pg_temp.ev(12)),1::bigint,'record who removed the link');
SELECT is((SELECT count(*) FROM storage.objects WHERE name=current_setting('test.image')),1::bigint,'no implicit permanent removal');
SELECT * FROM finish();
ROLLBACK;
