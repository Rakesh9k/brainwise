export type TourKey =
  | 'landing'
  | 'dashboard'
  | 'idea-intelligence'
  | 'business-brain'
  | 'competitive-intelligence'
  | 'market-watch'
  | 'brand-studio'
  | 'asset-library'
  | 'growth-director'
  | 'tasks-experiments'
  | 'business-performance'
  | 'reports';

export interface TourStep {
  id: string;
  targetId: string;
  title: string;
  instruction: string;
  whyItMatters?: string;
  placement?: 'top' | 'bottom' | 'left' | 'right';
  advanceOnTargetClick?: boolean;
}

export const SEEN_TOURS_STORAGE_KEY = 'brainwise_seen_tours_v1';

export const TOUR_GUIDES: Record<TourKey, { label: string; steps: TourStep[] }> = {
  landing: {
    label: 'BrainWise Website Walkthrough',
    steps: [
      {
        id: 'landing-step-1',
        targetId: 'landing-validator',
        title: 'Test Your Startup Idea Free Here',
        instruction:
          'Type any business idea—or click one of the trending Reddit & Quora chips below—to run an instant 15-section validation before creating an account.',
        whyItMatters: 'You get real market sizing (TAM/SAM/SOM) and verdict clarity in seconds.',
        placement: 'bottom',
      },
      {
        id: 'landing-step-2',
        targetId: 'landing-demo-cta',
        title: 'Preview a Complete Live Workspace',
        instruction:
          'Click "Explore Live Demo" to inspect a fully unlocked sample business (Solstice Craft Coffee), or "Start Free Workspace" to begin fresh.',
        whyItMatters: 'Zero signup required to explore how all departments connect together.',
        placement: 'bottom',
      },
      {
        id: 'landing-step-3',
        targetId: 'landing-workflow',
        title: 'Follow the Connected Architecture',
        instruction:
          'Click through stages 01 to 04 here to see how Idea Validation feeds your Business Brain, Competitive Edge, Brand Studio, and Growth Plan.',
        whyItMatters: 'Each module unlocks step-by-step so your AI never guesses.',
        placement: 'top',
      },
    ],
  },
  dashboard: {
    label: 'Home Command Center Tour',
    steps: [
      {
        id: 'dash-step-1',
        targetId: 'dashboard-launchpad',
        title: 'Start With Idea Validation',
        instruction:
          'Click "Click Here to Validate Your Idea" here whenever you haven’t approved a winning startup concept yet.',
        whyItMatters:
          'BrainWise focuses on one validated idea at a time to keep your Business Brain sharp.',
        placement: 'bottom',
      },
      {
        id: 'dash-step-2',
        targetId: 'dashboard-flow',
        title: 'Your 5-Stage Founder Roadmap',
        instruction:
          'Click any stage node along the wave to see exact checklist items needed to unlock the next department.',
        whyItMatters: 'Locked stages stay clearly marked until prior steps are complete.',
        placement: 'bottom',
      },
      {
        id: 'dash-step-3',
        targetId: 'dashboard-focus',
        title: 'Your Single Highest-Leverage Move',
        instruction:
          'Use this Command Card button whenever you aren’t sure what to do next—it always points directly to your current bottleneck.',
        whyItMatters: 'Eliminates guesswork across all 14 departments.',
        placement: 'bottom',
      },
      {
        id: 'dash-step-4',
        targetId: 'sidebar-nav',
        title: 'Progressive Navigation Rail',
        instruction:
          'Tools with a Lock badge stay dimmed and frosted until unlocked. Click "All 14 Departments" anytime for the full directory.',
        whyItMatters: 'Shows only what is ready right now so you stay focused.',
        placement: 'right',
      },
    ],
  },
  'idea-intelligence': {
    label: 'Idea Validation Hub Tour',
    steps: [
      {
        id: 'idea-step-1',
        targetId: 'idea-prompt-box',
        title: 'Enter Your Idea or Pick a Forum Trend',
        instruction:
          'Describe your business idea in plain English, or click any live Reddit/Quora startup topic below, then click "Validate My Idea".',
        whyItMatters: 'Runs TAM/SAM/SOM sizing, competitor mapping, SWOT, and kill-switch checks.',
        placement: 'bottom',
      },
      {
        id: 'idea-step-2',
        targetId: 'idea-approve-btn',
        title: 'Approve 1 Idea to Unlock Business Brain',
        instruction:
          'Once your report opens, review the verdict and click "Finalize & Approve" to graduate that single winning idea into your Business Brain.',
        whyItMatters: 'Unlocks Business Brain, Competitive Intelligence, and Market Watch.',
        placement: 'top',
      },
      {
        id: 'idea-step-3',
        targetId: 'exec-status-pills',
        title: 'Live Grounding & Proof Controls',
        instruction:
          'Check live validation status pills here or press Cmd/Ctrl+I ("Proof Drawer") to inspect exact sources and credit escrow.',
        whyItMatters:
          'Truth Checks automatically refund credits if an unverified claim is detected.',
        placement: 'bottom',
      },
    ],
  },
  'business-brain': {
    label: 'Business Brain Tour',
    steps: [
      {
        id: 'brain-step-1',
        targetId: 'exec-primary-action',
        title: 'Verify Facts & Ground Your Memory',
        instruction:
          'Click here to confirm AI-inferred facts or upload pitch decks/PDFs so your Business Brain stays 100% accurate.',
        whyItMatters: 'User-confirmed facts override AI inferences across every downstream tool.',
        placement: 'bottom',
      },
      {
        id: 'brain-step-2',
        targetId: 'brain-lifecycle-banner',
        title: 'Single-Idea Lock & Pivot Control',
        instruction:
          'Your Business Brain commits to one active venture. If you ever want to switch ideas, click "Abandon Idea & Pivot" here.',
        whyItMatters: 'Keeps brand voice, pricing, and competitors cleanly separated.',
        placement: 'bottom',
      },
      {
        id: 'brain-step-3',
        targetId: 'exec-proof-drawer',
        title: 'Inspect Provenance Lineage',
        instruction:
          'Open the Proof Drawer anytime to audit which facts are User-Confirmed vs AI-Inferred.',
        placement: 'left',
      },
    ],
  },
  'competitive-intelligence': {
    label: 'Competitive Intelligence Tour',
    steps: [
      {
        id: 'comp-step-1',
        targetId: 'exec-primary-action',
        title: 'Discover or Add Direct Competitors',
        instruction:
          'Click here to auto-discover rivals or add a competitor domain to benchmark pricing tiers and positioning.',
        placement: 'bottom',
      },
      {
        id: 'comp-step-2',
        targetId: 'exec-secondary-action',
        title: 'Open 24-Section Competitive Dossier',
        instruction:
          'Inspect deep white-space comparisons, review complaint clusters, and extract differentiation wedges.',
        placement: 'bottom',
      },
    ],
  },
  'market-watch': {
    label: 'Market Watch Radar Tour',
    steps: [
      {
        id: 'mw-step-1',
        targetId: 'exec-primary-action',
        title: 'Add Rivals to Live Watchlist',
        instruction:
          'Track pricing updates, product launches, and messaging shifts across competitors in one digest.',
        placement: 'bottom',
      },
      {
        id: 'mw-step-2',
        targetId: 'exec-secondary-action',
        title: 'Convert Any Signal Into a Growth Test',
        instruction:
          'Turn a competitor move directly into a structured experiment inside Growth Planner with 1 click.',
        placement: 'bottom',
      },
    ],
  },
  'brand-studio': {
    label: 'AI Brand Studio Tour',
    steps: [
      {
        id: 'brand-step-1',
        targetId: 'exec-primary-action',
        title: 'Create Vector Identity & Static Carousels',
        instruction:
          'Start by generating SVG logo concepts and brand voice rules grounded in your Business Brain—or craft multi-slide social carousels.',
        placement: 'bottom',
      },
      {
        id: 'brand-step-2',
        targetId: 'exec-secondary-action',
        title: 'Export Design Tokens',
        instruction:
          'Copy your brand palette and typography tokens as JSON/CSS anytime for your website or print assets.',
        placement: 'bottom',
      },
    ],
  },
  'asset-library': {
    label: 'Asset Library & Collateral Tour',
    steps: [
      {
        id: 'asset-step-1',
        targetId: 'asset-library-actions',
        title: 'Packaging, Print & Static Collateral Locker',
        instruction:
          'All vector logos, business cards, flyers, packaging dielines, and static carousels live here. Use AI Assistant to craft or refine collateral.',
        placement: 'bottom',
      },
    ],
  },
  'growth-director': {
    label: 'Growth Planner Tour',
    steps: [
      {
        id: 'growth-step-1',
        targetId: 'exec-primary-action',
        title: 'Build Your 30-Day Launch Roadmap & Sprint',
        instruction:
          'Generate your prioritized roadmap first, then switch on Today’s Focus Sprint timer to knock out daily actions.',
        placement: 'bottom',
      },
      {
        id: 'growth-step-2',
        targetId: 'exec-secondary-action',
        title: 'Add Custom Action Tasks',
        instruction:
          'Create high-impact tasks anytime and track completion velocity straight from your Home Dashboard.',
        placement: 'bottom',
      },
    ],
  },
  'tasks-experiments': {
    label: 'Growth Experiments Tour',
    steps: [
      {
        id: 'exp-step-1',
        targetId: 'exec-primary-action',
        title: 'Prioritize Tasks & Growth Tests',
        instruction:
          'Design measurable acquisition hypotheses and track sprint tasks without guessing what moves the needle.',
        placement: 'bottom',
      },
    ],
  },
  'business-performance': {
    label: 'Analytics & Performance Tour',
    steps: [
      {
        id: 'perf-step-1',
        targetId: 'exec-primary-action',
        title: 'Generate Board-Ready Executive Reports',
        instruction:
          'Export weekly/monthly summaries grounded in live goals, sprint velocity, and connected integrations.',
        placement: 'bottom',
      },
      {
        id: 'perf-step-2',
        targetId: 'exec-secondary-action',
        title: 'Inspect Marketing Funnel Attribution',
        instruction:
          'Connect GA4, Meta, Shopify, or Cashfree in Settings to stream real acquisition & ROI metrics.',
        placement: 'bottom',
      },
    ],
  },
  reports: {
    label: 'Executive Reports Tour',
    steps: [
      {
        id: 'rep-step-1',
        targetId: 'exec-primary-action',
        title: 'Export Live Workspace Reports',
        instruction:
          'Download structured PDF/CSV summaries synthesizing your Business Brain, goals, and sprint results.',
        placement: 'bottom',
      },
    ],
  },
};

export function getTourForRoute(route: string): TourKey | null {
  if (route === 'landing') return 'landing';
  if (route in TOUR_GUIDES) return route as TourKey;
  return null;
}

export function getSeenTours(storage?: Pick<Storage, 'getItem'> | null): TourKey[] {
  const store =
    storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (!store) return [];
  try {
    const raw = store.getItem(SEEN_TOURS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is TourKey => typeof item === 'string' && item in TOUR_GUIDES)
      : [];
  } catch {
    return [];
  }
}

export function hasSeenTour(tourKey: TourKey, storage?: Pick<Storage, 'getItem'> | null): boolean {
  return getSeenTours(storage).includes(tourKey);
}

export function markTourSeen(
  tourKey: TourKey,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
): TourKey[] {
  const store =
    storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  const current = getSeenTours(store);
  const next = current.includes(tourKey) ? current : [...current, tourKey];
  if (store) {
    try {
      store.setItem(SEEN_TOURS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
}

export function resetSeenTours(storage?: Pick<Storage, 'removeItem'> | null): void {
  const store =
    storage !== undefined ? storage : typeof localStorage !== 'undefined' ? localStorage : null;
  if (store) {
    try {
      store.removeItem(SEEN_TOURS_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
}

export function resolveAvailableTourSteps(
  steps: TourStep[],
  targetExists: (targetId: string) => boolean
): TourStep[] {
  return steps.filter((step) => targetExists(step.targetId));
}
