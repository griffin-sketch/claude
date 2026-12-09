/** Custom videos Griffin makes by hand, priced by length. Shown on /custom and the homepage. */
export const CUSTOM_TIERS = [
  { id: "30", length: "30 seconds", price: 75, fit: "A quick social post or a teaser for one standout listing" },
  { id: "60", length: "60 seconds", price: 150, fit: "A full walkthrough of a typical home" },
  { id: "90", length: "90 seconds", price: 215, fit: "Larger homes with more rooms and outdoor space to show" },
  { id: "120", length: "2 minutes", price: 275, fit: "Luxury and estate listings that deserve the full story" },
] as const;

export const CUSTOM_INCLUDES = [
  "Made by hand by Griffin, edited to your notes",
  "You see it before you pay",
  "Unlimited small edits",
  "Ready within 24 hours",
  "Yours to use anywhere: MLS, social, your website",
];
