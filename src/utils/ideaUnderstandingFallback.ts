/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { IdeaUnderstandingResult } from '../types/brainwise';
import { isIndiaGeography, resolveIdeaGeography } from './geography';

/**
 * Deterministic, region-aware fallback for Step 02 (Concept Understanding & Scope)
 * when offline or operating in unauthenticated/sample showcase mode.
 */
export function buildLocalIdeaUnderstanding(
  rawPrompt: string,
  explicitGeography?: string
): IdeaUnderstandingResult {
  const clean = rawPrompt.trim();
  const lower = clean.toLowerCase();

  const resolvedGeo = resolveIdeaGeography(clean, explicitGeography);
  const assumedLocation = resolvedGeo.assumedLocation;
  const isIndiaGeo = isIndiaGeography(assumedLocation);

  let fallbackIndustry = 'Consumer Goods & Retail';
  let fallbackSubIndustry = 'Specialty Retail & Commerce';
  let fallbackCat = 'Commercial Service';
  let fallbackGroups = [
    'Urban aspirational professionals',
    'Enterprise decision makers',
    'Digital-first consumers',
  ];
  let fallbackCompetitors = isIndiaGeo
    ? ['Reliance Retail / ITC', 'Direct D2C Challengers', 'Emerging Boutique Brands']
    : ['Global Category Incumbents', 'Venture-Backed Challengers', 'Specialty Regional Leaders'];
  let fallbackModels = [
    'Direct Commercial Sales',
    'B2B Enterprise Retainer',
    'Subscription Commerce',
  ];
  let fallbackQuestions = isIndiaGeo
    ? [
        'What is the willingness-to-pay in INR for specialized differentiation?',
        'Which distribution channel (D2C, Quick-Commerce, B2B) delivers the lowest CAC in India?',
        'What are the minimum initial capital requirements in ₹ for early market validation?',
      ]
    : [
        `What is the customer willingness-to-pay for specialized differentiation in ${assumedLocation}?`,
        'Which distribution channel delivers the lowest blended CAC in target regional markets?',
        'What are the minimum capital expenditures required for initial market validation?',
      ];
  let keyAssumptions = isIndiaGeo
    ? [
        'Indian target buyers will pay a premium for verified quality and convenience.',
        'Initial market validation can be completed within 14 to 30 days using lean digital pilots.',
      ]
    : [
        `Target buyers in ${assumedLocation} will pay a premium for verified quality and differentiation.`,
        'Initial market validation can be completed within 14 to 30 days.',
      ];

  if (/\b(chocolate|chocolates|confectionery|cacao|cocoa)\b/i.test(lower)) {
    fallbackIndustry = 'Specialty Food & Confectionery';
    fallbackSubIndustry = 'Artisan & Premium Chocolate';
    fallbackCat = 'Craft Food & Beverage';
    fallbackGroups = [
      'Affluent urban millennials',
      'Corporate gifting managers',
      'Celebratory & holiday gift curators',
    ];
    fallbackCompetitors = isIndiaGeo
      ? ['Paul And Mike', 'Cadbury Bournville', 'Fabelle', 'Manam Chocolate']
      : ['Dandelion Chocolate', 'Vosges Haut-Chocolat', 'Tony’s Chocolonely', 'Valrhona'];
    fallbackModels = isIndiaGeo
      ? ['D2C Online E-Commerce', 'B2B Corporate Gifting', 'Modern Trade Consignment']
      : ['D2C Cold-Pack Subscription', 'B2B Executive Gifting', 'Specialty Grocery Retail'];
    keyAssumptions = isIndiaGeo
      ? [
          'Average Order Value for gifting exceeds ₹800–₹1,500.',
          'FSSAI licensing and insulated batch packaging stay under ₹50,000 for pilot runs.',
        ]
      : [
          'Average Order Value for tasting flights exceeds $35–$65 USD.',
          'Insulated fulfillment costs stay under 14% of AOV.',
        ];
  } else if (
    /\b(mental|wellness|therapy|mindfulness|meditation|counseling|psychology|stress|anxiety|depression|mood|psychiatry)\b/i.test(
      lower
    )
  ) {
    fallbackIndustry = 'Healthcare & Life Sciences';
    fallbackSubIndustry = 'Digital Mental Health & Behavioral Wellness';
    fallbackCat = 'Mobile Mental Health Application & Tele-Counseling';
    fallbackGroups = [
      'Urban working professionals managing stress and burnout',
      'Young adults seeking accessible confidential therapy',
      'Corporate HR leaders seeking employee wellness programs',
    ];
    fallbackCompetitors = isIndiaGeo
      ? ['Wysa', 'Headspace', 'Calm', 'BetterHelp', 'Amaha Health']
      : ['Headspace', 'Calm', 'BetterHelp', 'Talkspace', 'Spring Health'];
    fallbackModels = [
      'Monthly/Annual Guided Subscription',
      'B2B Corporate EAP Enterprise Licenses',
      'Pay-per-Session Tele-Therapy Commission',
    ];
  } else if (
    /\b(accounting|bookkeeping|bookkeeper|chartered accountant|ca firm|ledger|tax|gst|audit|payroll|software|saas|ai|fintech|invoice|invoicing|billing|crm|erp|workflow|automation)\b/i.test(
      lower
    )
  ) {
    fallbackIndustry = 'B2B Software & Commercial Technology';
    fallbackSubIndustry = isIndiaGeo
      ? 'Cloud Application SaaS & GST FinTech'
      : 'B2B Cloud Automation & Financial SaaS';
    fallbackCat = 'SaaS Application';
    fallbackGroups = isIndiaGeo
      ? ['MSME business owners', 'Chartered accountants', 'Digital agency founders']
      : ['SMB finance teams', 'Fractional CFOs & bookkeepers', 'Growing SaaS agencies'];
    fallbackCompetitors = isIndiaGeo
      ? ['Zoho Books', 'TallyPrime', 'Khatabook', 'Vyapar']
      : ['QuickBooks Online', 'Xero', 'FreshBooks', 'Wave Financial'];
    fallbackModels = ['Monthly/Annual Tiered Subscription', 'Usage-Based API add-ons'];
    fallbackQuestions = isIndiaGeo
      ? [
          'What is CAC via CA partner referrals vs Google search in India?',
          'How quickly can Tally / GST portal imports onboard Indian MSMEs?',
        ]
      : [
          `What is CAC via accounting firm partners vs search ads in ${assumedLocation}?`,
          'What net dollar retention (NDR) supports SMB tier expansion?',
        ];
  } else if (/\b(drone|drones|uav|aviation)\b/i.test(lower)) {
    fallbackIndustry = 'Aerospace & Autonomous Logistics';
    fallbackSubIndustry = 'Autonomous Drone Delivery & Fleet Solutions';
    fallbackCat = 'Autonomous Air Logistics';
    fallbackGroups = [
      'District hospitals & diagnostic lab chains',
      'Rural emergency healthcare centers',
      'Express e-commerce operators',
    ];
    fallbackCompetitors = isIndiaGeo
      ? ['Skye Air Mobility', 'TechEagle Innovations', 'Redwing Labs', 'IdeaForge']
      : ['Zipline', 'Wing (Alphabet)', 'Matternet', 'Flytrex'];
    fallbackModels = ['Per-Flight Autonomous Transport Contracts', 'Turnkey Fleet Leasing'];
  } else if (
    /\b(solar|clean energy|renewable|photovoltaic|charging station|charging stations)\b/i.test(
      lower
    ) ||
    /\b(ev|evs|electric vehicle|electric vehicles)\b/i.test(lower)
  ) {
    fallbackIndustry = 'Clean Energy & Sustainable Infrastructure';
    fallbackSubIndustry = /\b(ev|evs|electric vehicle|charging)\b/i.test(lower)
      ? 'EV Mobility & Charging Infrastructure'
      : 'Rooftop Solar & Distributed Power';
    fallbackCat = 'CleanTech Infrastructure';
    fallbackGroups = [
      'Commercial complex & warehouse operators',
      'Multi-unit residential associations',
      'Urban fleet operators',
    ];
    fallbackCompetitors = isIndiaGeo
      ? /\b(ev|evs|electric vehicle)\b/i.test(lower)
        ? ['Ather Grid', 'BluSmart', 'Ola Electric', 'Statiq']
        : ['Tata Power Solar', 'Freyr Energy', 'Waaree Energies']
      : /\b(ev|evs|electric vehicle)\b/i.test(lower)
        ? ['ChargePoint', 'Tesla Supercharger', 'EVgo', 'Electrify America']
        : ['Sunrun', 'Tesla Energy', 'Sunnova', 'Enphase Commercial'];
    fallbackModels = ['Zero-Capex RESCO / PPA', 'Turnkey EPC with Long-Term O&M'];
  } else if (/\b(salon|salons|spa|spas|beauty|skincare|cosmetics)\b/i.test(lower)) {
    fallbackIndustry = 'Personal Care & Wellness Services';
    fallbackSubIndustry = 'Premium Salon & Aesthetics';
    fallbackCat = 'Brick-and-Mortar Consumer Services';
    fallbackGroups = [
      'High-net-worth urban professionals',
      'Bridal & event styling clients',
    ];
    fallbackCompetitors = isIndiaGeo
      ? ['Toni & Guy', 'Bounce Salon & Spa', 'Looks Salon', 'Geetanjali Salon']
      : ['Drybar', 'Madison Reed', 'Sola Salon Studios', 'Ulta Salon'];
    fallbackModels = ['High-Margin In-Salon Appointments', 'Annual Privilege Membership'];
  } else if (/\b(coffee|roastery|cafe|cafes|espresso)\b/i.test(lower)) {
    fallbackIndustry = 'Food & Beverage Services';
    fallbackSubIndustry = 'Specialty Coffee & Roastery';
    fallbackCat = 'Food Hospitality';
    fallbackGroups = [
      'Urban office workers & specialty coffee connoisseurs',
      'Remote professionals ordering curated recurring roasts',
    ];
    fallbackCompetitors = isIndiaGeo
      ? ['Blue Tokai Coffee Roasters', 'Third Wave Coffee', 'Subko Coffee', 'Sleepy Owl']
      : ['Blue Bottle Coffee', 'Trade Coffee', 'Stumptown Roasters', 'Cometeer'];
    fallbackModels = isIndiaGeo
      ? ['D2C Pouch & Bean Subscription', 'Aggregator Quick-Delivery + Office Pantry Accounts']
      : ['Omnichannel Cafe + Bean Subscription', 'Direct D2C E-Commerce'];
    fallbackQuestions = isIndiaGeo
      ? [
          'Can single-origin pouch COGS + shipping stay below 32% of ₹600–₹950 AOV?',
          'How fast can D2C subscribers shift away from Zomato/Swiggy commissions?',
        ]
      : [
          `Can roasted bean COGS + parcel delivery stay under 34% in ${assumedLocation}?`,
          'What Day-90 subscription retention rate sustains $25–$40 digital CAC?',
        ];
  } else if (
    /\b(pet|pets|dog|dogs|cat|cats|puppy|puppies|kitten|kittens|veterinary|vet|vets)\b/i.test(
      lower
    )
  ) {
    fallbackIndustry = 'Pet Care & Veterinary Services';
    fallbackSubIndustry = 'Premium Pet Nutrition & Veterinary Telehealth';
    fallbackCat = 'Pet Lifestyle & Animal Health';
    fallbackGroups = ['Urban pet parents seeking clean nutrition', 'First-time pet adopters'];
    fallbackCompetitors = isIndiaGeo
      ? ['Heads Up For Tails', 'Supertails', 'Zigly', 'Wiggles.in']
      : ['The Farmer’s Dog', 'Chewy Autoship', 'BarkBox', 'Ollie Pets'];
    fallbackModels = [
      'Recurring Monthly Nutrition Subscription',
      'On-Demand Mobile Grooming & Vet Telehealth',
    ];
  }

  return {
    rawPrompt: clean,
    businessConcept: clean,
    industry: fallbackIndustry,
    subIndustry: fallbackSubIndustry,
    productServiceCategory: fallbackCat,
    potentialCustomerGroups: fallbackGroups,
    geographicContext: {
      assumedLocation,
      isUserSpecified: resolvedGeo.isUserSpecified,
      assumptionReason: resolvedGeo.assumptionReason,
    },
    possibleBusinessModels: fallbackModels,
    likelyMarketCategory: fallbackIndustry,
    relevantCompetitors: fallbackCompetitors,
    importantResearchQuestions: fallbackQuestions,
    keyAssumptions,
    missingInformation: ['Target pricing tier', 'Initial distribution model preference'],
  };
}
