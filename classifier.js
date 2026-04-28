/**
 * classifier.js — Urgency classification engine
 *
 * Traffic-light model (mirrors Entra Change Tracker):
 *   🔴 urgent  — action required within ~90 days
 *   🟡 plan    — review within 90–180 days
 *   🟢 radar   — informational, no immediate action
 *   ⚫ expired — past deadline / archived
 *
 * Classification is done in two passes:
 *   1. Keyword scoring on title + description
 *   2. Age-based decay (old items graduate to expired)
 */

// ─────────────────────────────────────────────────────────────────────────────
// Keyword signal tables — weighted by impact
// ─────────────────────────────────────────────────────────────────────────────

const URGENT_KEYWORDS = [
  // Hard deadlines
  'deadline', 'expires', 'mandatory', 'compulsory', 'required by',
  'effective immediately', 'immediate', 'action required',
  'non-compliance', 'suspension', 'revocation', 'penalty',
  // UAE-specific regulatory triggers
  'accreditation renewal', 'license renewal', 'program suspension',
  'visa requirement', 'enrollment quota', 'fee submission',
  'compliance deadline', 'inspection date', 'audit required',
  // Time pressure signals
  'within 30 days', 'within 60 days', 'this term', 'this semester',
  'before end of', 'last date', 'final date', 'closing date',
];

const PLAN_KEYWORDS = [
  // Forward-looking actions
  'announced', 'new framework', 'revised framework', 'updated policy',
  'new requirements', 'updated requirements', 'new guidelines',
  'consultation open', 'feedback invited', 'review period',
  'pilot program', 'implementation date', 'rollout',
  // Common "action soon" signals seen in public announcements
  'opens registration', 'registration open', 'registration now open',
  'applications open', 'call for applications', 'apply now',
  'now open', 'enrolment open', 'enrollment open',
  'launches', 'introduces', 'approves',
  // Higher-ed regulation / accreditation signals
  'circular', 'circulars', 'regulatory guide', 'regulatory guides',
  'licensure', 'licencing', 'license', 'licence',
  'accreditation', 'accreditation standards', 'program accreditation',
  'obef', 'outcomes-based evaluation', 'outcomes based evaluation',
  'data submission', 'kpi', 'framework', 'guide', 'guidelines', 'manual',
  // UAE regulatory bodies signalling change
  'caa announces', 'khda announces', 'adek announces', 'moe announces',
  'ministry of education announces', 'new standard', 'revised standard',
  'policy update', 'regulation update', 'curriculum change',
  'faculty requirement', 'staffing change', 'new program approved',
  // Time horizon 3–6 months
  'next academic year', 'next semester', 'coming year', 'upcoming cycle',
  'from 2026', 'from 2027', 'effective next',
];

const RADAR_KEYWORDS = [
  // Informational / strategic
  'strategy', 'initiative', 'vision', 'roadmap', 'plan',
  'discussion', 'proposal', 'draft', 'concept paper',
  'research', 'study', 'report', 'publication',
  'conference', 'summit', 'workshop', 'forum',
  'award', 'recognition', 'ranking', 'benchmark',
  'global trend', 'international', 'unesco', 'oecd', 'qs ranking',
  'the ranking', 'best practice', 'innovation',
  // UAE long-horizon signals
  'uae 2031', 'national agenda', 'centennial', 'stem initiative',
  'digital transformation', 'ai in education', 'edtech',
];

// ─────────────────────────────────────────────────────────────────────────────
// Age thresholds (in days)
// ─────────────────────────────────────────────────────────────────────────────

const AGE_THRESHOLDS = {
  urgent:  90,   // > 90 days old → demote to expired
  plan:    180,  // > 180 days old → demote to expired
  radar:   365,  // > 1 year old → demote to expired
};

// ─────────────────────────────────────────────────────────────────────────────
// Additional UAE-specific tag extraction
// ─────────────────────────────────────────────────────────────────────────────

const TAG_PATTERNS = [
  { pattern: /\b(accreditation|CAA)\b/i,              tag: 'Accreditation' },
  { pattern: /\b(KHDA|Dubai school)\b/i,              tag: 'KHDA · Dubai' },
  { pattern: /\b(ADEK|Abu Dhabi)\b/i,                 tag: 'ADEK · Abu Dhabi' },
  { pattern: /\b(visa|immigration|ICA)\b/i,           tag: 'Visa & Immigration' },
  { pattern: /\b(scholarship|bursary|grant)\b/i,      tag: 'Scholarships' },
  { pattern: /\b(curriculum|syllabus)\b/i,            tag: 'Curriculum' },
  { pattern: /\b(assessment|exam|examination)\b/i,    tag: 'Assessment' },
  { pattern: /\b(fee[s]?|tuition)\b/i,                tag: 'Fees' },
  { pattern: /\b(faculty|teacher|staff)\b/i,          tag: 'Faculty & Staff' },
  { pattern: /\b(AI|artificial intelligence)\b/i,     tag: 'AI & Digital' },
  { pattern: /\b(wellbeing|mental health|counsell?or)\b/i, tag: 'Wellbeing' },
  { pattern: /\b(ranking|QS|THE|benchmark)\b/i,       tag: 'Rankings' },
  { pattern: /\b(QFEmirates|NQF|qualifications framework)\b/i, tag: 'QFEmirates · NQF' },
  { pattern: /\b(international student[s]?)\b/i,      tag: 'International Students' },
  { pattern: /\b(higher secondary|grade 10|grade 11|grade 12)\b/i, tag: 'Higher Secondary' },
  { pattern: /\b(university|higher education|university)\b/i, tag: 'University' },
];

// ─────────────────────────────────────────────────────────────────────────────
// Main classify function
// ─────────────────────────────────────────────────────────────────────────────

export function classifyEntry(entry) {
  const searchText = `${entry.title} ${entry.description}`.toLowerCase();
  const ageInDays  = getAgeInDays(entry.pubDate);

  // Step 1: Keyword scoring
  const urgentScore = scoreKeywords(searchText, URGENT_KEYWORDS);
  const planScore   = scoreKeywords(searchText, PLAN_KEYWORDS);
  const radarScore  = scoreKeywords(searchText, RADAR_KEYWORDS);

  let urgency;

  if (urgentScore >= 2) {
    urgency = 'urgent';
  } else if (urgentScore >= 1 || planScore >= 1) {
    urgency = 'plan';
  } else if (planScore >= 1 || radarScore >= 1) {
    urgency = 'radar';
  } else {
    // Default new items to radar; older items to expired
    urgency = ageInDays > 180 ? 'expired' : 'radar';
  }

  // Step 2: Age-based decay — override if item is too old for its urgency level
  if (AGE_THRESHOLDS[urgency] && ageInDays > AGE_THRESHOLDS[urgency]) {
    urgency = 'expired';
  }

  // Step 3: Extract additional tags from content
  const extraTags = extractTags(searchText);
  const allTags   = [...new Set([...entry.tags, ...extraTags])];

  // Step 4: Extract a deadline hint if present
  const deadline = extractDeadline(searchText);

  // Step 5: Build a short display date
  const displayDate = formatDisplayDate(entry.pubDate);

  return {
    id:          entry.guid,
    guid:        entry.guid,
    urgency,
    title:       entry.title,
    body:        truncate(entry.description, 220),
    source:      entry.sourceName,
    sourceId:    entry.sourceId,
    link:        entry.link,
    tags:        allTags.slice(0, 6),         // cap at 6 tags for UI
    prof:        entry.prof,
    deadline,
    date:        displayDate,
    pubDate:     entry.pubDate,
    ageInDays,
    scores: { urgentScore, planScore, radarScore }, // debug info
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function scoreKeywords(text, keywords) {
  let score = 0;
  for (const kw of keywords) {
    if (text.includes(kw.toLowerCase())) score++;
  }
  return score;
}

function extractTags(text) {
  const tags = [];
  for (const { pattern, tag } of TAG_PATTERNS) {
    if (pattern.test(text)) tags.push(tag);
  }
  return tags;
}

function extractDeadline(text) {
  // Look for explicit day counts near deadline language
  const patterns = [
    /(\d+)\s*days?\s*(left|remaining|to go)/i,
    /deadline[:\s]+(\w+ \d{1,2},?\s*\d{4})/i,
    /by\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}/i,
    /before\s+(\d{1,2}\s+\w+\s+\d{4})/i,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m) return m[0];
  }
  return null;
}

function getAgeInDays(isoDate) {
  const now      = Date.now();
  const pub      = new Date(isoDate).getTime();
  const diffMs   = now - pub;
  return Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
}

function formatDisplayDate(isoDate) {
  const d = new Date(isoDate);
  return d.toLocaleDateString('en-GB', {
    day:   'numeric',
    month: 'short',
    year:  'numeric',
  });
}

function truncate(str, maxLen) {
  if (!str || str.length <= maxLen) return str;
  return str.slice(0, maxLen).replace(/\s+\S*$/, '') + '…';
}
