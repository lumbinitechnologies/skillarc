// These local rehearsal questions are examples only. No employer participation is implied.
export const TARGET_COMPANIES = [
  { id: "general", name: "General Tech Standard", badge: "Standard" },
  { id: "google", name: "Google", badge: "Tier 1" },
  { id: "amazon", name: "Amazon", badge: "Tier 1" },
  { id: "microsoft", name: "Microsoft", badge: "Tier 1" },
  { id: "tcs", name: "TCS (Digital / Prime)", badge: "Mass / Enterprise" },
  { id: "infosys", name: "Infosys (Specialist)", badge: "Enterprise" },
  { id: "accenture", name: "Accenture", badge: "Consulting" },
  { id: "startup", name: "High-Growth Unicorn", badge: "Product" },
];

export const TARGET_ROLES = [
  { id: "software_engineer", label: "Software Engineer (SDE / Full Stack)" },
  { id: "frontend_engineer", label: "Frontend Engineer (React / Next.js / Web)" },
  { id: "backend_engineer", label: "Backend & Distributed Systems" },
  { id: "data_scientist", label: "Data Scientist / AI & ML Engineer" },
  { id: "devops_cloud", label: "Cloud & DevOps Infrastructure" },
  { id: "product_manager", label: "Product Manager (Technical PM)" },
];

export const INTERVIEW_TRACKS = [
  { id: "technical_dsa", label: "Technical DSA & Problem Solving" },
  { id: "system_design", label: "System Design & Architecture" },
  { id: "core_cs", label: "Core CS (DBMS, OS, Networks, Web)" },
  { id: "behavioral_hr", label: "Behavioral & Leadership Principles (STAR)" },
  { id: "comprehensive", label: "Comprehensive Full-Stack Round" },
];

interface InterviewQuestionFallback {
  question: string;
  category: string;
  hint: string;
  expectedKeywords: string[];
}

const DOMAIN_QUESTIONS: Record<string, InterviewQuestionFallback[]> = {
  software_engineer: [
    {
      category: "Data Structures & Algorithms",
      question: "How would you design and implement a Least Recently Used (LRU) Cache? Explain the time complexity of the get and put operations, and explain why a Doubly Linked List combined with a Hash Map is the optimal data structure.",
      hint: "Think about constant-time removal from arbitrary positions and constant-time key lookup.",
      expectedKeywords: ["Hash Map", "Doubly Linked List", "O(1) time", "head", "tail", "eviction"],
    },
    {
      category: "System Design & Scalability",
      question: "Walk me through how you would architect a URL shortener service (like bit.ly) designed to handle 100 million new URLs per month with low latency and high availability. What database and hashing strategies would you choose?",
      hint: "Consider Base62 encoding vs MD5/SHA256, collision handling, and caching hot URLs with Redis.",
      expectedKeywords: ["Base62", "Distributed ID Generator", "Redis cache", "Relational / NoSQL", "Sharding", "Collision"],
    },
    {
      category: "Concurrency & Distributed Systems",
      question: "Explain the difference between Optimistic Concurrency Control (OCC) and Pessimistic Locking. In what scenarios would you choose one over the other in a high-throughput financial or e-commerce transaction system?",
      hint: "Consider contention rate, row-level database locks, version numbers, and rollback overhead.",
      expectedKeywords: ["Version column", "Row-level lock", "Contention", "ACID", "Deadlock", "Rollback"],
    },
    {
      category: "Web Architecture & Performance",
      question: "What happens from the moment a user types a URL into a browser and presses Enter until the web page is fully rendered on screen? Describe the networking, security, and browser rendering lifecycle.",
      hint: "Cover DNS lookup, TCP 3-way handshake, TLS negotiation, DOM tree construction, CSSOM, layout, and repaint.",
      expectedKeywords: ["DNS", "TCP Handshake", "TLS", "HTTP/2", "DOM", "CSSOM", "Render Tree", "Paint"],
    },
    {
      category: "Distributed Caching & Consistency",
      question: "Describe the Cache-Aside (Lazy Loading) vs Write-Through vs Write-Back caching strategies. How do you mitigate cache stampede (thundering herd) and ensure data consistency in multi-region deployments?",
      hint: "Mention mutex locking, probabilistic early expiration (XFetch), and TTL jitter.",
      expectedKeywords: ["Cache-Aside", "Write-Through", "Thundering Herd", "TTL", "Redis", "Mutex"],
    },
    {
      category: "Database Indexing & Query Optimization",
      question: "How do B+ Trees differ from B-Trees in relational databases (e.g., PostgreSQL/MySQL)? Why are B+ Trees favored for range scans and clustered index lookups?",
      hint: "All records are in leaf nodes linked as a singly/doubly linked list, while internal nodes only store keys.",
      expectedKeywords: ["B+ Tree", "Leaf nodes", "Linked List", "Range scans", "Disk I/O", "Clustered Index"],
    },
    {
      category: "Behavioral & Engineering Leadership",
      question: "Tell me about a challenging technical bug or production outage you investigated and resolved. How did you diagnose the root cause, communicate with stakeholders, and prevent recurrence?",
      hint: "Use the STAR method: Situation, Task, Action, Result. Highlight observability, post-mortems, and automated safeguards.",
      expectedKeywords: ["Logs / Metrics", "Root Cause Analysis", "Rollback", "Post-mortem", "Monitoring", "Prevention"],
    },
  ],
  data_scientist: [
    {
      category: "Machine Learning Fundamentals",
      question: "Explain the Bias-Variance tradeoff. How do techniques like L1 (Lasso) and L2 (Ridge) regularization help in mitigating overfitting, and what is the key difference in their effect on feature weights?",
      hint: "L1 introduces sparsity / feature selection, while L2 shrinks coefficients asymptotically toward zero.",
      expectedKeywords: ["Bias", "Variance", "Overfitting", "L1 Lasso Sparsity", "L2 Ridge Penalty", "Generalization"],
    },
    {
      category: "Deep Learning & Transformers",
      question: "How does the Self-Attention mechanism in Transformer architectures differ from traditional Recurrent Neural Networks (RNNs) and LSTMs in capturing long-range sequential dependencies?",
      hint: "Mention parallelization, query-key-value dot-product scaling, and quadratic vs sequential time complexity.",
      expectedKeywords: ["QKV vectors", "Scaled Dot-Product", "Parallelization", "Vanishing Gradient", "Context window"],
    },
    {
      category: "Model Evaluation & Imbalanced Data",
      question: "Suppose you are evaluating a highly imbalanced dataset (e.g., credit card fraud detection where positive cases are 0.1%). Why is ROC-AUC or Accuracy misleading, and which evaluation metrics would you prioritize?",
      hint: "Discuss Precision-Recall AUC (PR-AUC), F1-Score, Confusion Matrix, and Cost-sensitive learning.",
      expectedKeywords: ["Imbalance", "Precision", "Recall", "F1 Score", "PR-AUC", "False Positives"],
    },
    {
      category: "MLOps & Feature Store",
      question: "How do you detect and handle Concept Drift and Data Drift in production ML pipelines? What automated retraining and monitoring strategies would you set up?",
      hint: "Discuss Kolmogorov-Smirnov test, Population Stability Index (PSI), sliding window validation, and canary rollouts.",
      expectedKeywords: ["Concept Drift", "Data Drift", "PSI", "Feature Store", "Canary Deployment", "Retraining"],
    },
  ],
  product_manager: [
    {
      category: "Product Strategy & Metrics",
      question: "How would you define North Star and secondary guardrail metrics for a peer-to-peer ride sharing mobile app during an expansion into tier-2 cities?",
      hint: "Balance supply/demand liquidity, booking conversion, driver churn, and safety metrics.",
      expectedKeywords: ["North Star", "Liquidity", "Driver Utilization", "Churn Rate", "CAC / LTV", "Safety"],
    },
    {
      category: "Execution & Prioritization",
      question: "Your engineering team has 4 weeks remaining in the quarter and 3 competing critical feature requests from Sales, Marketing, and Customer Support. How do you systematically prioritize what ships?",
      hint: "Use prioritization frameworks like RICE (Reach, Impact, Confidence, Effort) or MoSCoW.",
      expectedKeywords: ["RICE framework", "Business Impact", "Effort", "Stakeholder Alignment", "Tradeoffs"],
    },
    {
      category: "Product Teardown & Growth",
      question: "If user retention on day 7 drops by 20% following a major onboarding redesign, how do you diagnose whether it is an activation friction, cohort mismatch, or technical defect?",
      hint: "Segment by platform, analyze funnel drop-off step-by-step, check crash rates, and run session replays.",
      expectedKeywords: ["Funnel analysis", "Cohort segmentation", "Activation", "Drop-off", "A/B testing"],
    },
  ],
  behavioral_hr: [
    {
      category: "Conflict Resolution & Teamwork",
      question: "Describe a situation where you had a fundamental technical disagreement with a teammate or lead engineer regarding architecture or design. How did you navigate the conversation to reach an optimal resolution?",
      hint: "Focus on objective data, prototyping/benchmarking, empathy, and disagree-and-commit principles.",
      expectedKeywords: ["Objective data", "Benchmark", "Empathy", "Disagree and commit", "Team cohesion"],
    },
    {
      category: "Handling Ambiguity & Tight Deadlines",
      question: "Tell me about a time you were assigned a project with ambiguous requirements and an aggressive deadline. How did you scope the MVP and drive progress?",
      hint: "Highlight requirement clarification, scoping minimum viable deliverables, and iterative feedback loops.",
      expectedKeywords: ["MVP", "Clarifying assumptions", "Milestones", "Communication", "Delivery"],
    },
    {
      category: "Failure & Resilience",
      question: "Tell me about a time an initiative or project you led did not meet its targets or failed outright. What was the failure, what did you learn, and how did you adapt?",
      hint: "Be honest about ownership, avoid blaming others, focus on the pivot and long-term systemic learning.",
      expectedKeywords: ["Ownership", "Root cause", "Action taken", "Learnings", "Systemic improvement"],
    },
  ],
};

export function localQuestion(role: string, track: string, number: number) {
  const topic = track === "behavioral_hr" ? track : role
  const focused = DOMAIN_QUESTIONS[topic] ?? DOMAIN_QUESTIONS.software_engineer
  const fallback = Object.values(DOMAIN_QUESTIONS).flat().filter(item => !focused.includes(item))
  const item = [...focused, ...fallback][number - 1]
  return { question: item.question, evaluationFocus: [item.hint, ...item.expectedKeywords], followUps: [] }
}
