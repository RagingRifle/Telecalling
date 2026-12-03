Frontend — What users see and interact with
Technology	Purpose	Why we're using it
React	Builds the UI	Component-based, flexible for a complex CRM
TypeScript	Adds types to JavaScript	Catches errors early and makes large projects easier to maintain
Vite	Runs the dev server and builds frontend	Fast development and builds
Tailwind CSS	Styling	Rapid, consistent UI design
shadcn/ui	UI components	Reusable tables, dialogs, dropdowns, forms, etc.
TanStack Query	Fetches and manages API data	Handles loading, caching, refreshing and server state
React Hook Form	Manages forms	Efficient form handling
Zod	Validates data	Validates form and data structures
TanStack Table	Builds data tables	Sorting, filtering, pagination, flexible student tables
Recharts	Charts and analytics	Dashboards, performance reports and visualizations


2. Backend — The brain of the CRM
Technology	Purpose	Why we're using it
Node.js	Runs JavaScript on the server	Backend runtime
NestJS	Builds backend APIs and business logic	Structured, modular and scalable architecture
REST API	Connects frontend and backend	Standard communication method
Swagger / OpenAPI	Documents and tests APIs	Makes API development easier to understand and test
TypeScript	Backend programming language	Type safety and maintainability

What NestJS will handle: Authentication, student management, lead allocation, permissions, follow-ups, calling workflows, university access and business rules.

3. Database — Where the CRM stores its data
Technology	Purpose	Why we're using it
PostgreSQL	Stores persistent data	Reliable, relational, suitable for complex CRM data
Prisma ORM	Communicates with PostgreSQL	Type-safe database queries and migrations

What PostgreSQL will store:
- Students and their academic details
- Leads and enquiries
- Employees and users
- Universities and courses
- Call records
- Follow-ups
- Applications
- Shortlisting decisions
- Audit records
What Prisma does:

Instead of writing raw SQL for every operation, NestJS can use Prisma to interact with the database.

For example:
const students = await prisma.student.findMany();


Prisma translates our code into database operations.

4. Cache, background tasks and real-time communication
Technology	Purpose	Why we're using it
Redis	Fast temporary storage	Caching, sessions and coordination
BullMQ	Background jobs	Scheduled follow-ups, bulk tasks, retries and processing
Socket.IO	Realtime communication	Live updates, call status, notifications

Example: If 500 students need automated follow-up reminders, BullMQ can process these jobs in the background instead of blocking the main backend.

Redis acts as the supporting infrastructure for queues and other fast operations.

5. Authentication and security
Technology	Purpose
JWT	Authentication tokens
bcrypt or Argon2	Password hashing
RBAC	Role-based access control
Audit logs	Records important actions
Optional 2FA	Additional login security

Initial roles:
- Admin
- Manager
- Caller
- University user
The backend will enforce permissions, not merely hide buttons in the frontend.

6. File storage
Technology	Purpose
Amazon S3 or S3-compatible storage	Stores files

Files could include:
- Student passports
- Academic transcripts
- Certificates
- Offer letters
- Documents for university applications

Login	Who uses it	Access
Admin	CRM owner / administrator	Full system access, users, settings, leads, reports
Manager	Team managers	Team management, student allocation, monitoring, reports
Caller	Telecalling staff	Assigned students, calls, follow-ups, notes
University	University admissions staff	Shared student profiles, shortlisting, selection decisions