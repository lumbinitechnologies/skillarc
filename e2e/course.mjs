import { fixtureId as id } from '../scripts/fixtures/academic.mjs';
import { fixtures, rows } from './local.mjs';

// Two sections of the same subject with separate teachers. Keep this catalog
// independent from the complete curriculum required by admissions.
export const subject = id(1501);
export const section = id(1502);
export const adjacent = id(1503);
export const facultyPage = '/dashboard/faculty/subjects/' + subject;
export const studentPage = '/dashboard/student/subjects/' + subject;
export const assignmentPage = key => studentPage + '/assignments/' + key;
export const person = async name => (await rows(fixtures().from('users').select('id')
  .eq('email',name+'@skillarc-fixtures.invalid').single())).id;
export const day = offset => new Date(Date.now()+offset*86400000).toISOString().slice(0,10);

export async function course() {
  const db = fixtures();
  const [teacher, other, reader, partner, visitor, guardian] = await Promise.all(
    ['lab-tutor','lab-second','lab-reader','lab-partner','lab-visitor','lab-family'].map(person));
  const save = (table,data) => rows(db.from(table).upsert(data));
  const campus = id(100), program = id(1500);
  const placement = {institution_id:campus,program_id:program,semester:1};
  await save('programs',{id:program,institution_id:campus,organization_id:id(1),
    department_id:id(101),name:'Resource studies'});
  await save('sections',[section,adjacent].map((key,i)=>({...placement,id:key,name:'Studio '+(i+1)})));
  await save('subjects',{...placement,id:subject,name:'Field notes',code:'LAB1501',credits:3});
  await save('faculty_subjects',[teacher,other].map((faculty_id,i)=>({
    id:id(1504+i),faculty_id,subject_id:subject,section_id:i?adjacent:section,
    institution_id:campus,semester:1,academic_year:'2026-2027',
  })));
  for (const [i,student_id] of [reader,partner,visitor].entries()) {
    const section_id = i===2 ? adjacent : section;
    const trainer_id = i===2 ? other : teacher;
    const enrolment_id = id(1506+i);
    await save('students',{id:student_id, ...placement,section_id,registration_number:'LAB150'+i});
    await save('enrolments',{id:enrolment_id,institution_id:campus,program_id:program,section_id,student_id,
      trainer_id,status:'ACTIVE',started_at:day(-25),ended_at:day(120)});
    await save('enrolment_units',{id:id(1510+i),enrolment_id,subject_id:subject,trainer_id,
      status:'ACTIVE',planned_start:day(-25),planned_end:day(120)});
  }
  await save('parent_student_relations',{id:id(1513),parent_id:guardian,student_id:reader,relationship:'guardian'});
  return {db,teacher,other,reader,partner,visitor,guardian};
}

export async function task(number,title,fields={}) {
  const {db,teacher} = await course();
  const key = id(number);
  await rows(db.from('assignments').insert({id:key,faculty_id:teacher,subject_id:subject,
    section_ids:[section],title,type:'Assignment',max_score:100,description:'Describe the sequence.',...fields}));
  return key;
}

export async function resource(number) {
  const {db,teacher} = await course();
  const path = 'faculty-'+teacher+'/field-'+number+'.txt';
  const bytes = Buffer.from('Observation '+number);
  await rows(db.storage.from('assignments').upload(path,bytes,{contentType:'text/plain'}));
  const key = await task(number,'Archive '+number,{type:'Material',files:['storage://assignments/'+path]});
  return {db,key,path,bytes,url:'/api/storage/assignments?path='+encodeURIComponent(path)};
}
