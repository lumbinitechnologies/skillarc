import {randomUUID} from "node:crypto"
import {test,expect,signIn} from "./roles.mjs"
import {asUser,fixtures,rows} from "./local.mjs"
import {person} from "./course.mjs"
import {fixtureId as id} from "../scripts/fixtures/academic.mjs"

const base="/api/search"
const search=async(page,q)=>{
  const response=await page.request.get(base,{params:{q}})
  expect(response.status()).toBe(200)
  expect.soft(response.headers()["cache-control"],"Personal search results must not be cached").toContain("no-store")
  const {results}=await response.json()
  expect(Array.isArray(results)).toBe(true)
  for(const item of results){
    expect(Object.keys(item).sort()).toEqual(["href","id","subtitle","title","type"])
    expect(item.href).toMatch(/^\/dashboard\//)
  }
  return results
}
const dialog=page=>page.getByRole("dialog",{name:"Search SkillArc"})
const query=page=>dialog(page).getByRole("combobox",{name:"Search pages and records"})
const trigger=page=>page.getByRole("button",{name:"Search",exact:true})
const option=(page,text)=>dialog(page).getByRole("option").filter({hasText:text})
async function begin(page,keys=false){
  await expect(trigger(page)).toBeEnabled()
  if(keys)await page.keyboard.press("Control+k")
  else await trigger(page).click()
  await expect(query(page)).toBeFocused()
}
const finished=async page=>{
  await expect(query(page)).toHaveAttribute("aria-busy","false")
}
const dashboard="/dashboard/"
test("search-campus-authority show only current directory records across campus, department and assigned programs",async({browser,request})=>{
  await roster(browser,request,true)
})
test("search-course-authority restrict course results to actual teaching and enrolment, and withhold them from unrelated roles",async({browser,request})=>{
  await roster(browser,request,false)
})
async function roster(browser,request,directory){
  expect((await request.get(base+"?q=designer")).status()).toBe(401)
  const designer=await person("designer"),neighbor=await person("neighbor")
  for(const [alias,design,other,course,art] of directory?[
    ["admin",true,true,id(104),true],
    ["admin-au",false,false,id(204),false],
    ["hod",true,false,id(104),true],
    ["program-head",false,false,id(104),false],
    ["coordinator",false,false,null,false],
  ]:[
    ["faculty",false,false,id(104),false],
    ["unassigned",false,false,null,false],
    ["student",false,false,id(104),false],
    ["student-au",false,false,id(204),false],
    ["guardian",false,false,null,false],
    ["org-admin",false,false,null,false],
    ["super-admin",false,false,null,false]
  ]){
    const page=await browser.newPage()
    try{
      await signIn(page,alias)
      const users=await search(page,"designer")
      expect(users.map(r=>r.id),alias).toEqual(design?[designer]:[])
      const siblings=await search(page,"neighbor")
      expect(siblings.map(r=>r.id),alias).toEqual(other?[neighbor]:[])
      const found=await search(page,"sYn101")
      expect(found.map(r=>r.id),alias).toEqual(course?[course]:[])
      if(course){
        const target=alias.startsWith("admin")?"institution-admin/subjects":alias==="program-head"?"program-head/courses":(["faculty","hod"].includes(alias)?"faculty":"student")+"/subjects/"+course
        expect(found[0]).toMatchObject({type:"Course",subtitle:"SYN101",href:dashboard+target})
      }
      const artResults=await search(page,"Illustration")
      expect(artResults.map(r=>r.id),alias).toEqual(art?[id(712)]:[])
      const catalogs=await search(page,"Computing")
      expect(catalogs.map(r=>r.id).sort(),alias).toEqual(alias==="admin"?[id(101),id(102)]:alias==="admin-au"?[id(201),id(202)]:[])
      const abroad=await search(page,"student-au")
      expect(abroad.map(r=>r.id),alias).toEqual(alias==="admin-au"?[await person("student-au")]:[])
    }finally{await page.close()}
  }
}

test("search-literal-query treat punctuation literally, reject malformed filters and limit stable results to five per category",async({page,login})=>{
 await login("admin")
 const db=fixtures()
 const names=Array.from({length:8},(_,i)=>({id:id(4510+i),name:"Searchable % group, "+i,role:"STUDENT",is_active:i!==1,
    department_id:id(101),institution_id:id(100),organization_id:id(1),email:"literal."+i+"@directory.invalid"}))
 await rows(db.from("users").insert([...names].reverse()))
 try{
  const matches=await search(page,"Searchable % group,")
  expect(matches.map(r=>r.id)).toEqual([0,2,3,4,5].map(i=>names[i].id))
  expect(await search(page," searchABLE % GROUP,  ")).toEqual(matches)
  expect(await search(page,"literal.1@directory.invalid")).toEqual([])
  expect((await search(page,"literal.6@directory.invalid")).map(r=>r.id)).toEqual([names[6].id])
  expect(await search(page,"__")).toEqual([])
  expect(await search(page,"%%")).toEqual([])
  expect(await search(page,"**")).toEqual([])
  expect(await search(page," ")).toEqual([])
  expect(await search(page,"S")).toEqual([])
  for(const path of ["q=One&q=Two","q=One&role=SUPER_ADMIN","q=aa%00b","q=one%0atwo","q="+"t".repeat(101)]){
    const response=await page.request.get(base+"?"+path)
    expect(response.status()).toBe(400)
    expect((await response.json()).results).toEqual([])
  }
  expect(await rows(db.from("users").select("id,role,is_active").in("id",names.map(u=>u.id)).order("id")))
    .toEqual(names.map(({id,role,is_active})=>({id,role,is_active})))
 }finally{
   await rows(db.from("users").delete().in("id",names.map(u=>u.id)).like("email","literal.%@directory.invalid"))
 }
})

test("search-live-grants remove revoked matches immediately and keep independent teaching access out of program rosters",async({login,page})=>{
 await login("coordinator")
 const db=fixtures()
 const administrator=await asUser("admin")
 const head=await asUser("coordinator")
 const key=await person("coordinator")
 const grant={head_id:key,institution_id:id(100),program_id:id(710)}
 const lesson={id:id(4550),faculty_id:key,institution_id:id(100),subject_id:id(712),section_id:id(711),semester:1}
 const visible=async(term,ids)=>{
   const match=await search(page,term)
   expect(match.map(i=>i.id)).toEqual(ids)
   expect(await rows(head.rpc("search_website",{p_query:term}))).toEqual(match)
   return match
 }
 const revoke=()=>rows(administrator.from("program_head_assignments").delete().eq("head_id",key).eq("program_id",grant.program_id))
 const remove=()=>rows(db.from("faculty_subjects").delete().eq("faculty_id",key).eq("id",lesson.id))
 const learner=await person("designer")
 await visible("Illustration",[])
 await visible("designer",[])
 try{
   await rows(administrator.from("program_head_assignments").insert(grant))
   await visible("designer",[learner])
   expect((await visible("Illustration",[id(712)]))[0].href).toBe(dashboard+"program-head/courses")
   await rows(db.from("faculty_subjects").insert(lesson))
   await revoke()
   await visible("designer",[])
   expect((await visible("Illustration",[id(712)]))[0].href).toBe(dashboard+"faculty/subjects/"+id(712))
   await begin(page)
   await query(page).fill("Illustration")
   await option(page,"ART101").click()
   await expect(page).toHaveURL(dashboard+"faculty/subjects/"+id(712))
   await expect(page.getByText(/Illustration/).first()).toBeVisible()
   await remove()
   await visible("Illustration",[])
   await page.reload()
   await expect(page).not.toHaveURL(dashboard+"faculty/subjects/"+id(712))
   await expect(page.getByText(/Illustration/)).toHaveCount(0)
 }finally{
   await remove()
   await revoke()
 }
})

test("search-application-pages show each role its own available pages including enabled tools and keep disabled modules hidden",async({browser})=>{
 test.setTimeout(210_000)
 for(const [alias,include,exclude] of [
   ["super-admin",/Audit Logs/,/Billing Desk/],
   ["org-admin",/Events/,/Audit Logs/],
   ["admin",/Interventions/,/Audit Logs/],
   ["hod",/Timetable Builder/,/Departments/],
   ["program-head",/Timetable Builder/,/Billing Desk/],
   ["faculty",/Attendance/,/Billing Desk/],
   ["student",/Fees & Billing/,/Interventions/],
   ["guardian",/Assignments/,/To Do Lists/],
   ["admin-au",/Attendance/,/Interventions|Billing Desk|Intake Cohorts/],
   ["student-au",/Timetable/,/Fees & Billing|Grades|Report Card/],
 ]){
   const page=await browser.newPage()
   try{
    await signIn(page,alias)
    await begin(page)
    await expect(option(page,include).first()).toBeVisible()
    await expect(option(page,exclude)).toHaveCount(0)
    for(const title of ["Account profile","Account settings","Notifications"])
      await expect(option(page,title)).toHaveCount(1)
    await query(page).fill("home")
    await finished(page)
    await expect(option(page,"Overview")).toHaveCount(1)
    await query(page).press("Escape")
    await expect(trigger(page)).toBeFocused()
   }finally{await page.close()}
 }
})

test("search-keyboard-navigation filter pages by keyword and open a student course by code with keyboard focus and phone width",async({page,login})=>{
 await login("student")
 await page.setViewportSize({width:375,height:740})
 await begin(page,true)
 const box=query(page)
 await expect(box).toHaveAttribute("aria-expanded","true")
 await expect(dialog(page).getByRole("listbox")).toBeVisible()
 await expect(option(page,"Overview")).toHaveAttribute("aria-selected","true")
 await box.press("ArrowUp")
 await expect(option(page,"Notifications")).toHaveAttribute("aria-selected","true")
 await box.press("ArrowDown")
 await expect(option(page,"Overview")).toHaveAttribute("aria-selected","true")
 await box.fill("invoice")
 await finished(page)
 await expect(option(page,"Fees & Billing")).toBeVisible()
 await box.press("Escape")
 await expect(trigger(page)).toBeFocused()
 await begin(page)
 await expect(box).toHaveValue("")
 await box.fill("syn101")
 await finished(page)
 const course=option(page,"SYN101")
 await expect(course).toBeVisible()
 await expect(course).toHaveAttribute("aria-selected","true")
 await expect(box).toHaveAttribute("aria-activedescendant",await course.getAttribute("id"))
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
 await box.press("Enter")
 await expect(page).toHaveURL(dashboard+"student/subjects/"+id(104))
 await expect(page.getByText(/Data structures and practical problem solving/i).first()).toBeVisible()
 await page.reload()
 await expect(page.getByText(/Data structures and practical problem solving/i).first()).toBeVisible()
 await expect(dialog(page)).toHaveCount(0)
})

test("search-current-query discard a stale response and recover from empty, unavailable and invalid results before opening a department course",async ({page,login})=>{
 await login("hod")
 await begin(page,true)
 const box=query(page), status=dialog(page).getByRole("status")
 await box.fill("Unknown catalog entry")
 await expect(status).toContainText("No results")
 const stale=Promise.withResolvers()
 const first=Promise.withResolvers()
 const done=Promise.withResolvers()
 await page.route("**/api/search?*",async route=>{
   const term=new URL(route.request().url()).searchParams.get("q")
   if(term==="SYN101"){
     const response=await route.fetch()
     first.resolve()
     await stale.promise
     try{await route.fulfill({response})}catch{}finally{done.resolve()}
     return
   }
   await route.continue()
 })
 try{
   await box.fill("SYN101")
   await first.promise
   await expect(status).toContainText("Searching records")
   await expect(box).toHaveAttribute("aria-busy","true")
   await box.fill("Illustration")
   await expect(option(page,"ART101")).toBeVisible()
 }finally{stale.resolve()}
 await done.promise
 await expect(option(page,"SYN101")).toHaveCount(0)
 await expect(option(page,"ART101")).toBeVisible()
 await page.unroute("**/api/search?*")
 await page.route("**/api/search?*",route=>route.fulfill({status:503,json:{results:[]}}),{times:1})
 await box.fill("ART101")
 await expect(status).toContainText("could not be loaded")
 await expect(option(page,"ART101")).toHaveCount(0)
 const retry=dialog(page).getByRole("button",{name:"Try again"})
 await page.route("**/api/search?*",route=>route.fulfill({json:{results:[
   {id:randomUUID(),title:"Wrong target",subtitle:"Hidden",type:"Course",href:"https://unavailable.invalid"}
 ]}}),{times:1})
 await retry.click()
 await expect(retry).toBeVisible()
 await expect(option(page,"Wrong target")).toHaveCount(0)
 await retry.click()
 await expect(box).toBeFocused()
 await expect(option(page,"ART101")).toBeVisible()
 await option(page,"ART101").click()
 await expect(page).toHaveURL(dashboard+"faculty/subjects/"+id(712))
 await expect(page.getByText(/Illustration/).first()).toBeVisible()
})
