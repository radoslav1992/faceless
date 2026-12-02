// Builds shared/icon-data.ts: the built-in icon library of the explainer graphics (shared/icons.ts). The icons are
// Lucide's (ISC licence, the set the app's own interface uses): each is read from lucide-react and turned, by the same
// reader that takes an administrator's own SVG files (shared/svg-icon.ts), into plain path data of moves, lines and
// cubic curves in absolute coordinates on the icon's 24 × 24 grid. The browser draws that with a canvas path and the
// renderer with an ASS drawing, so both show the same icon.
//
// To add an icon: add a line to LIBRARY below (its Lucide name, what it shows, its category) and run
//   node scripts/build-icons.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { svgIcon } from "../shared/svg-icon.ts";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const iconsDir = join(root, "node_modules/lucide-react/dist/esm/icons");

/** [Lucide name, what it shows (the words people and the planner search by), category]. */
const LIBRARY = [
  // Money
  ["landmark", "Bank", "money"], ["banknote", "Cash, money", "money"], ["coins", "Coins, savings", "money"], ["credit-card", "Card, payment", "money"],
  ["wallet", "Wallet, budget", "money"], ["piggy-bank", "Savings", "money"], ["percent", "Percent, interest rate", "money"], ["receipt", "Bill, receipt, fee", "money"],
  ["hand-coins", "Loan, payment", "money"], ["circle-dollar-sign", "Price, cost", "money"], ["euro", "Euro", "money"], ["badge-percent", "Discount, offer", "money"],
  ["trending-up", "Growth, rise", "money"], ["trending-down", "Fall, loss", "money"], ["chart-column", "Chart, statistics", "money"], ["chart-pie", "Share, split", "money"],
  ["chart-line", "Trend, graph", "money"], ["calculator", "Calculation", "money"], ["scale", "Balance, law, compare", "money"], ["tag", "Price tag", "money"],
  ["shopping-cart", "Shopping, buy", "money"], ["store", "Shop, store", "money"], ["gift", "Gift, bonus", "money"], ["gem", "Value, premium", "money"],
  ["dollar-sign", "Dollar, money", "money"], ["pound-sterling", "Pound", "money"], ["badge-dollar-sign", "Paid, price badge", "money"], ["circle-percent", "Rate, commission", "money"],
  ["chart-bar", "Bars, comparison", "money"], ["chart-area", "Area chart, volume", "money"], ["chart-candlestick", "Stocks, trading", "money"], ["chart-no-axes-combined", "Results, performance", "money"],
  ["trending-up-down", "Ups and downs, volatility", "money"], ["wallet-cards", "Cards, accounts", "money"], ["receipt-text", "Invoice", "money"], ["receipt-euro", "Bill in euro", "money"],
  // Work
  ["briefcase", "Work, job, business", "work"], ["building-2", "Company, office", "work"], ["handshake", "Deal, agreement", "work"], ["file-text", "Document, contract", "work"],
  ["signature", "Signature, sign", "work"], ["clipboard-list", "Plan, checklist", "work"], ["presentation", "Presentation", "work"], ["megaphone", "Marketing, announcement", "work"],
  ["mail", "Email, letter", "work"], ["phone", "Call, phone", "work"], ["message-circle", "Message, chat", "work"], ["users", "Team, people, customers", "work"],
  ["user", "Person, customer", "work"], ["user-check", "Approved person, hire", "work"], ["target", "Goal, target", "work"], ["rocket", "Launch, start-up", "work"],
  ["lightbulb", "Idea, tip", "work"], ["puzzle", "Solution, fit", "work"], ["layers", "Layers, levels", "work"], ["list-checks", "Tasks, to-do", "work"],
  ["factory", "Factory, industry", "work"], ["warehouse", "Warehouse, stock", "work"], ["construction", "Construction, under way", "work"], ["hard-hat", "Builder, safety", "work"],
  ["cog", "Process, mechanism", "work"], ["package", "Package, product", "work"], ["package-check", "Delivered, order done", "work"], ["boxes", "Stock, inventory", "work"],
  ["clipboard-check", "Checked, approved list", "work"], ["file-check", "Approved document", "work"], ["file-warning", "Problem document", "work"], ["folder-open", "Folder, files", "work"],
  ["inbox", "Inbox, requests", "work"], ["send", "Send, submit", "work"], ["printer", "Print", "work"], ["archive", "Archive", "work"],
  ["calendar-days", "Calendar, schedule", "work"], ["bell", "Reminder, notification", "work"], ["bookmark", "Saved, bookmark", "work"], ["pin", "Pinned, important", "work"],
  ["paperclip", "Attachment", "work"], ["kanban", "Board, project", "work"], ["workflow", "Workflow, steps", "work"], ["network", "Network, structure", "work"],
  ["filter", "Filter, funnel", "work"], ["sliders-horizontal", "Adjust, options", "work"], ["qr-code", "QR code", "work"], ["barcode", "Barcode, product code", "work"],
  // Home and life
  ["house", "Home, house, mortgage", "home"], ["key-round", "Key, access", "home"], ["door-open", "Door, entry", "home"], ["bed", "Bed, sleep", "home"],
  ["sofa", "Living room, comfort", "home"], ["hammer", "Build, repair", "home"], ["wrench", "Tool, fix", "home"], ["paint-roller", "Renovation, paint", "home"],
  ["plug", "Electricity, power", "home"], ["droplet", "Water", "home"], ["flame", "Fire, heat, hot", "home"], ["thermometer", "Temperature", "home"],
  ["baby", "Baby, child", "home"], ["paw-print", "Pet, animal", "home"], ["shirt", "Clothes, fashion", "home"], ["shopping-bag", "Purchase, bag", "home"],
  ["house-plus", "New home", "home"], ["door-closed", "Closed door", "home"], ["fence", "Fence, yard", "home"], ["armchair", "Armchair, rest", "home"],
  ["lamp", "Lamp, light", "home"], ["fan", "Fan, cooling", "home"], ["heater", "Heating", "home"], ["air-vent", "Air conditioning", "home"],
  ["washing-machine", "Laundry", "home"], ["refrigerator", "Fridge", "home"], ["microwave", "Microwave, kitchen", "home"], ["bath", "Bath", "home"],
  ["shower-head", "Shower", "home"], ["bed-double", "Bedroom", "home"], ["blinds", "Window, blinds", "home"], ["flashlight", "Torch, look for", "home"],
  ["power", "On, off", "home"], ["battery", "Battery", "home"], ["battery-charging", "Charging", "home"], ["battery-low", "Low battery, tired", "home"],
  // People and feelings
  ["heart", "Love, favourite", "people"], ["smile", "Happy, satisfied", "people"], ["frown", "Unhappy, problem", "people"], ["laugh", "Laughing, joy", "people"],
  ["angry", "Angry", "people"], ["meh", "Indifferent, so-so", "people"], ["annoyed", "Annoyed", "people"], ["heart-crack", "Heartbreak, break-up", "people"],
  ["heart-handshake", "Care, partnership", "people"], ["hand-heart", "Help, giving", "people"], ["users-round", "Group, community", "people"], ["user-round", "Person", "people"],
  ["user-plus", "New member, join", "people"], ["user-minus", "Leaving, fewer people", "people"], ["user-x", "Rejected person, fired", "people"], ["person-standing", "A person, body", "people"],
  ["accessibility", "Accessibility, everyone", "people"], ["ear", "Listen, hearing", "people"], ["glasses", "Glasses, look", "people"], ["party-popper", "Celebration, party", "people"],
  ["message-circle-heart", "Kind words", "people"], ["speech", "Speech, speaking", "people"], ["contact", "Contact, profile", "people"], ["venetian-mask", "Mask, secret", "people"],
  // Health
  ["heart-pulse", "Health, heartbeat", "health"], ["pill", "Medicine, pill", "health"], ["stethoscope", "Doctor", "health"], ["dumbbell", "Fitness, training", "health"],
  ["brain", "Brain, mind, psychology", "health"], ["activity", "Activity, pulse", "health"], ["moon", "Night, sleep", "health"], ["sun", "Day, sun, energy", "health"],
  ["bike", "Bike, sport", "health"], ["footprints", "Steps, walk", "health"], ["leaf", "Nature, eco", "health"], ["syringe", "Vaccine, injection", "health"],
  ["pill-bottle", "Medication, supplements", "health"], ["bandage", "Wound, first aid", "health"], ["hospital", "Hospital", "health"], ["ambulance", "Emergency, ambulance", "health"],
  ["weight", "Weight", "health"], ["cigarette-off", "No smoking", "health"], ["wine-off", "No alcohol", "health"], ["thermometer-snowflake", "Cold, fever", "health"],
  ["heart-off", "Heart risk", "health"], ["ear-off", "Hearing loss", "health"], ["bone", "Bone, skeleton", "health"], ["biohazard", "Infection, hazard", "health"],
  // Food and drink
  ["apple", "Healthy food, fruit", "food"], ["utensils", "Meal, restaurant", "food"], ["coffee", "Coffee, break", "food"], ["cooking-pot", "Cooking", "food"],
  ["salad", "Salad, diet", "food"], ["pizza", "Pizza, fast food", "food"], ["sandwich", "Sandwich, lunch", "food"], ["soup", "Soup", "food"],
  ["beef", "Meat, steak", "food"], ["fish", "Fish", "food"], ["egg", "Egg", "food"], ["egg-fried", "Breakfast", "food"],
  ["milk", "Milk, dairy", "food"], ["wine", "Wine", "food"], ["beer", "Beer", "food"], ["cup-soda", "Soft drink", "food"],
  ["ice-cream-cone", "Ice cream", "food"], ["cake", "Cake, birthday", "food"], ["cake-slice", "Dessert", "food"], ["cookie", "Cookie, snack", "food"],
  ["croissant", "Pastry, bakery", "food"], ["candy", "Sweets, sugar", "food"], ["carrot", "Vegetables", "food"], ["cherry", "Cherries, fruit", "food"],
  ["grape", "Grapes, vineyard", "food"], ["banana", "Banana", "food"], ["citrus", "Lemon, orange, vitamin C", "food"], ["wheat", "Wheat, bread, gluten", "food"],
  ["chef-hat", "Chef, recipe", "food"], ["utensils-crossed", "Dining", "food"], ["martini", "Cocktail, bar", "food"], ["glass-water", "Glass of water", "food"],
  ["donut", "Doughnut", "food"], ["nut", "Nuts", "food"], ["drumstick", "Chicken", "food"], ["ham", "Ham, pork", "food"],
  ["vegan", "Vegan, plant-based", "food"], ["bean", "Beans, protein", "food"], ["popcorn", "Popcorn, cinema snack", "food"], ["hand-platter", "Serving, waiter", "food"],
  // Travel and places
  ["map-pin", "Place, location", "travel"], ["map", "Map, route", "travel"], ["globe", "World, international", "travel"], ["compass", "Direction, explore", "travel"],
  ["luggage", "Luggage, trip", "travel"], ["mountain", "Mountain, challenge", "travel"], ["tent", "Camping", "travel"], ["trees", "Forest, park", "travel"],
  ["waves", "Sea, water", "travel"], ["hotel", "Hotel", "travel"], ["map-pinned", "Destination", "travel"], ["route", "Route, journey", "travel"],
  ["navigation", "Navigation, direction", "travel"], ["milestone", "Signpost, crossroads", "travel"], ["mountain-snow", "Peak, summit", "travel"], ["earth", "The Earth, planet", "travel"],
  ["building", "Building, city", "travel"], ["school", "School", "travel"], ["church", "Church, temple", "travel"], ["castle", "Castle, fortress", "travel"],
  // Transport
  ["car", "Car, drive", "transport"], ["plane", "Flight, travel", "transport"], ["train-front", "Train", "transport"], ["ship", "Ship, sea", "transport"],
  ["fuel", "Fuel, petrol", "transport"], ["bus", "Bus", "transport"], ["tram-front", "Tram, metro", "transport"], ["truck", "Truck, delivery", "transport"],
  ["tractor", "Tractor, farm", "transport"], ["sailboat", "Sailing boat", "transport"], ["car-front", "Vehicle", "transport"], ["cable-car", "Cable car, lift", "transport"],
  ["traffic-cone", "Roadworks, caution", "transport"], ["circle-parking", "Parking", "transport"],
  // Tech and media
  ["smartphone", "Phone, app", "tech"], ["laptop", "Laptop, computer", "tech"], ["monitor", "Screen", "tech"], ["wifi", "Internet, connection", "tech"],
  ["cloud", "Cloud", "tech"], ["database", "Data", "tech"], ["code", "Code, programming", "tech"], ["bot", "AI, robot", "tech"],
  ["cpu", "Chip, processor", "tech"], ["camera", "Camera, photo", "tech"], ["video", "Video", "tech"], ["mic", "Microphone, podcast", "tech"],
  ["headphones", "Audio, listen", "tech"], ["search", "Search, look closer", "tech"], ["settings", "Settings", "tech"], ["link", "Link", "tech"],
  ["download", "Download", "tech"], ["share-2", "Share", "tech"], ["globe-lock", "Online security", "tech"], ["mouse-pointer-click", "Click", "tech"],
  ["tablet", "Tablet", "tech"], ["watch", "Watch, wearable", "tech"], ["keyboard", "Keyboard, typing", "tech"], ["server", "Server", "tech"],
  ["hard-drive", "Storage, disk", "tech"], ["router", "Router, network", "tech"], ["usb", "USB", "tech"], ["bluetooth", "Bluetooth", "tech"],
  ["signal", "Signal, coverage", "tech"], ["antenna", "Antenna, broadcast", "tech"], ["rss", "Feed, news", "tech"], ["podcast", "Podcast", "tech"],
  ["at-sign", "Email address, mention", "tech"], ["hash", "Hashtag, number", "tech"], ["brain-circuit", "Artificial intelligence", "tech"], ["binary", "Binary, digital", "tech"],
  ["radar", "Radar, scan", "tech"], ["fingerprint", "Fingerprint, identity", "tech"], ["scan-face", "Face recognition", "tech"], ["git-branch", "Branch, versions", "tech"],
  ["satellite", "Satellite", "tech"], ["satellite-dish", "Satellite dish", "tech"], ["tv", "Television", "tech"], ["radio", "Radio", "tech"],
  // Learning
  ["graduation-cap", "Education, degree", "learn"], ["book-open", "Book, learn, read", "learn"], ["pencil", "Write, edit", "learn"], ["notebook-pen", "Notes", "learn"],
  ["languages", "Language, translation", "learn"], ["microscope", "Science, research", "learn"], ["flask-conical", "Experiment, test", "learn"], ["library", "Library, books", "learn"],
  ["book", "Book", "learn"], ["book-text", "Textbook, reading", "learn"], ["book-marked", "Marked book, chapter", "learn"], ["university", "University", "learn"],
  ["ruler", "Measure, ruler", "learn"], ["sigma", "Sum, maths", "learn"], ["pi", "Pi, maths", "learn"], ["quote", "Quote", "learn"],
  ["list-ordered", "Numbered list", "learn"], ["list-todo", "To-do list", "learn"], ["type", "Text, letters", "learn"], ["newspaper", "News, press", "learn"],
  // Science
  ["atom", "Atom, physics", "science"], ["dna", "DNA, genetics", "science"], ["flask-round", "Chemistry", "science"], ["test-tube", "Test tube, sample", "science"],
  ["test-tubes", "Lab tests", "science"], ["telescope", "Telescope, astronomy", "science"], ["orbit", "Orbit, space", "science"], ["radiation", "Radiation, nuclear", "science"],
  ["magnet", "Magnet, attract", "science"], ["zap", "Fast, energy, electricity", "science"], ["infinity", "Unlimited, forever", "science"], ["moon-star", "Night sky, stars", "science"],
  // History and culture
  ["crown", "King, queen, ruler", "history"], ["swords", "Battle, war", "history"], ["sword", "Sword, warrior", "history"], ["shield", "Shield, defence", "history"],
  ["scroll", "Scroll, ancient text", "history"], ["scroll-text", "Decree, document of the past", "history"], ["feather", "Quill, writing", "history"], ["stamp", "Seal, official", "history"],
  ["skull", "Death, danger", "history"], ["pickaxe", "Mining, digging", "history"], ["axe", "Axe", "history"], ["amphora", "Antiquity, pottery", "history"],
  ["hourglass", "Waiting, patience, time passing", "history"], ["anchor", "Stable, anchor, navy", "history"], ["flag", "Flag, nation, milestone", "history"], ["flag-triangle-right", "Banner, conquest", "history"],
  ["cross", "Cross, religion", "history"], ["bomb", "Bomb, explosion", "history"], ["crosshair", "Aim, target", "history"], ["medal", "Medal, honour", "history"],
  ["drama", "Theatre, drama", "history"], ["key-square", "Old key, secret", "history"],
  // Law and society
  ["gavel", "Court, verdict", "society"], ["vote", "Vote, election", "society"], ["siren", "Police, alarm", "society"], ["badge", "Badge, authority", "society"],
  ["id-card", "Identity card", "society"], ["hand-helping", "Aid, support", "society"], ["message-square", "Comment, opinion", "society"], ["messages-square", "Discussion, debate", "society"],
  ["lock-keyhole", "Private, sealed", "society"], ["shield-alert", "Threat, security risk", "society"], ["shield-x", "Unprotected, breach", "society"], ["shield-plus", "Extra protection", "society"],
  // Arts and music
  ["palette", "Art, colours", "arts"], ["brush", "Brush, painting", "arts"], ["paintbrush", "Paint, create", "arts"], ["music", "Music, notes", "arts"],
  ["music-2", "Song, melody", "arts"], ["mic-vocal", "Singer, voice", "arts"], ["guitar", "Guitar", "arts"], ["piano", "Piano, keys", "arts"],
  ["drum", "Drum, rhythm", "arts"], ["film", "Film, cinema", "arts"], ["clapperboard", "Filming, scene", "arts"], ["image", "Picture, photo", "arts"],
  ["images", "Gallery, photos", "arts"], ["pen-tool", "Design, vector", "arts"], ["speaker", "Speaker, sound", "arts"], ["disc-3", "Record, album", "arts"],
  ["ticket", "Ticket, event", "arts"], ["frame", "Frame, artwork", "arts"], ["shapes", "Shapes, design", "arts"], ["wand-sparkles", "Magic, effect", "arts"],
  ["scissors", "Cut", "arts"], ["sparkles", "New, special", "arts"],
  // Sport and games
  ["trophy", "Win, success", "sport"], ["volleyball", "Ball, volleyball", "sport"], ["goal", "Goal, football", "sport"], ["dices", "Dice, chance", "sport"],
  ["gamepad-2", "Gaming, console", "sport"], ["joystick", "Arcade, game", "sport"], ["dice-5", "Die, luck", "sport"], ["spade", "Cards, spade", "sport"],
  ["club", "Cards, club", "sport"], ["diamond", "Diamond, cards", "sport"], ["timer", "Timer, speed", "sport"], ["award", "Award, quality", "sport"],
  // Nature and animals
  ["tree-pine", "Pine, Christmas tree", "nature"], ["tree-deciduous", "Tree", "nature"], ["flower", "Flower", "nature"], ["flower-2", "Tulip, bloom", "nature"],
  ["sprout", "Sprout, growth, new start", "nature"], ["cloud-rain", "Rain, weather", "nature"], ["cloud-snow", "Snow", "nature"], ["cloud-lightning", "Storm, thunder", "nature"],
  ["cloud-sun", "Partly cloudy", "nature"], ["wind", "Wind", "nature"], ["rainbow", "Rainbow, hope", "nature"], ["snowflake", "Cold, winter", "nature"],
  ["droplets", "Drops, humidity", "nature"], ["sunrise", "Sunrise, morning", "nature"], ["sunset", "Sunset, evening", "nature"], ["thermometer-sun", "Heat, hot weather", "nature"],
  ["tornado", "Tornado, disaster", "nature"], ["umbrella", "Umbrella, protection", "nature"], ["bird", "Bird", "nature"], ["cat", "Cat", "nature"],
  ["dog", "Dog", "nature"], ["rabbit", "Rabbit", "nature"], ["turtle", "Turtle, slow", "nature"], ["bug", "Insect, bug", "nature"],
  ["squirrel", "Squirrel", "nature"], ["snail", "Snail, slow", "nature"], ["rat", "Mouse, rat", "nature"], ["shell", "Seashell", "nature"],
  // Time
  ["clock", "Time", "time"], ["calendar", "Date, deadline", "time"], ["alarm-clock", "Alarm, wake up", "time"], ["history", "History, past", "time"],
  ["calendar-check", "Scheduled, booked", "time"], ["refresh-cw", "Repeat, renew", "time"], ["calendar-clock", "Appointment, timing", "time"], ["bell-ring", "Alert, it is time", "time"],
  // Signs
  ["check", "Yes, done, right", "signs"], ["x", "No, wrong", "signs"], ["circle-check", "Approved, correct", "signs"], ["circle-x", "Rejected, mistake", "signs"],
  ["triangle-alert", "Warning, risk", "signs"], ["circle-alert", "Attention, important", "signs"], ["info", "Information", "signs"], ["circle-help", "Question", "signs"],
  ["ban", "Forbidden, avoid", "signs"], ["shield-check", "Protection, safe, insurance", "signs"], ["lock", "Locked, secure", "signs"], ["lock-open", "Open, unlocked", "signs"],
  ["eye", "See, visible", "signs"], ["eye-off", "Hidden", "signs"], ["star", "Star, best, rating", "signs"], ["thumbs-up", "Good, like", "signs"],
  ["thumbs-down", "Bad, dislike", "signs"], ["plus", "Plus, add", "signs"], ["minus", "Minus, less", "signs"], ["equal", "Equal", "signs"],
  ["arrow-right", "Next, leads to", "signs"], ["arrow-up", "Up, more", "signs"], ["arrow-down", "Down, less", "signs"], ["arrow-up-right", "Increase", "signs"],
  ["repeat", "Cycle, again", "signs"], ["hand", "Stop, hand", "signs"], ["badge-check", "Verified, genuine", "signs"], ["badge-alert", "Caution badge", "signs"],
  ["octagon-alert", "Stop, danger", "signs"], ["octagon-x", "Blocked, error", "signs"], ["circle-plus", "Add", "signs"], ["circle-minus", "Remove", "signs"],
  ["circle-dot", "Point, focus", "signs"], ["square-check", "Ticked, completed", "signs"], ["search-check", "Found, verified", "signs"], ["search-x", "Not found", "signs"],
  ["zoom-in", "Zoom in, detail", "signs"], ["message-circle-question", "Ask, FAQ", "signs"], ["message-circle-warning", "Warning message", "signs"], ["lightbulb-off", "No idea, myth", "signs"],
  ["trash-2", "Delete, waste", "signs"], ["save", "Save, keep", "signs"],
];
export const CATEGORIES = {
  money: "Money", work: "Work", home: "Home and life", people: "People and feelings", health: "Health", food: "Food and drink", travel: "Travel and places", transport: "Transport",
  tech: "Tech and media", learn: "Learning", science: "Science", history: "History and culture", society: "Law and society", arts: "Arts and music", sport: "Sport and games",
  nature: "Nature and animals", time: "Time", signs: "Signs",
};

/** One Lucide icon as the SVG file it stands for, read from its module's source (a list of [tag, attributes]). */
function svgOf(name) {
  const file = join(iconsDir, `${name}.js`);
  if (!existsSync(file)) throw new Error(`Lucide has no icon "${name}" in the installed version.`);
  const source = readFileSync(file, "utf8"), list = /createLucideIcon\("[^"]+",\s*(\[[\s\S]*?\])\s*\);/.exec(source);
  if (!list) throw new Error(`Couldn't read the icon "${name}".`);
  const shapes = Function(`return ${list[1]}`)().map(([tag, a]) => `<${tag} ${Object.entries(a).filter(([k]) => k !== "key").map(([k, v]) => `${k}="${v}"`).join(" ")}/>`);
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor">${shapes.join("")}</svg>`;
}

const seen = new Set();
const entries = LIBRARY.map(([name, label, category]) => {
  if (seen.has(name)) throw new Error(`"${name}" is listed twice.`);
  seen.add(name);
  if (!CATEGORIES[category]) throw new Error(`"${name}" has no known category.`);
  const read = svgIcon(svgOf(name), "box");
  if ("error" in read) throw new Error(`${name}: ${read.error}`);
  if (read.icon.mode !== "stroke") throw new Error(`${name} is not a line icon.`);
  return { name, label, category, d: read.icon.d };
});
const file = `// Generated by scripts/build-icons.mjs (run it to add icons): the built-in icons of the explainer graphics' library
// (shared/icons.ts). Icons from Lucide (https://lucide.dev, ISC licence), as path data on a 24 × 24 grid: absolute
// moves (M), lines (L) and cubic curves (C) only, to be stroked.

export const iconCategories = ${JSON.stringify(CATEGORIES)} as const;
export type IconCategory = keyof typeof iconCategories;
/** The built-in icons: each one's id, what it shows (searched by people and read by the planner) and its category. */
export const iconLibrary: readonly { id: string; label: string; category: IconCategory }[] = [
${entries.map((e) => `  { id: ${JSON.stringify(e.name)}, label: ${JSON.stringify(e.label)}, category: ${JSON.stringify(e.category)} },`).join("\n")}
];
export const builtInPaths: Record<string, string> = {
${entries.map((e) => `  ${JSON.stringify(e.name)}: ${JSON.stringify(e.d)},`).join("\n")}
};
`;
writeFileSync(join(root, "shared/icon-data.ts"), file);
console.log(`${entries.length} icons, ${Math.round(file.length / 1024)} KB`);
