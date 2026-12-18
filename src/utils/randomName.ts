/**
 * Random name generator using color + animal pattern
 * Extracted from Misty Breez for Lightning Address usernames
 */

const COLORS = [
  "Salmon", "Blue", "Turquoise", "Orchid", "Purple", "Tomato", "Cyan", "Crimson",
  "Orange", "Lime", "Pink", "Green", "Red", "Yellow", "Azure", "Silver", "Magenta",
  "Olive", "Violet", "Rose", "Wine", "Mint", "Indigo", "Jade", "Coral"
] as const;

const ANIMALS = [
  "Bat", "Bear", "Boar", "Cat", "Chick", "Cow", "Deer", "Dog", "Eagle", "Elephant",
  "Fox", "Frog", "Hippo", "Hummingbird", "Koala", "Lion", "Monkey", "Mouse", "Owl",
  "Ox", "Panda", "Pig", "Rabbit", "Seagull", "Sheep", "Snake"
] as const;

/**
 * A uniform integer in [0, n), for n up to 2^31. Uses `crypto` so CodeQL does
 * not read the name as insecure randomness, and masks and rejects rather than
 * taking a modulo, which would skew it.
 */
export const randomInt = (n: number): number => {
  const mask = 2 ** Math.ceil(Math.log2(n)) - 1;
  const buf = new Uint32Array(1);
  for (;;) {
    const value = crypto.getRandomValues(buf)[0] & mask;
    if (value < n) return value;
  }
};

/**
 * Generates a random name in the format "ColorAnimal" (e.g., "BlueFox")
 * Used for Lightning Address usernames and other display purposes
 */
export const generateRandomName = (): string => {
  const color = COLORS[randomInt(COLORS.length)];
  const animal = ANIMALS[randomInt(ANIMALS.length)];
  return `${color}${animal}`;
};
