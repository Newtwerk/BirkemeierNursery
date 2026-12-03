// Short Bible verses about trees, planting, harvest and work (King James Version,
// public domain) for the bottom right of the box tag. Each order always gets the same
// verse, so a reprinted tag matches the first one.
export const VERSES = [
  ['Genesis 2:15', 'And the LORD God took the man, and put him into the garden of Eden to dress it and to keep it.'],
  ['Genesis 8:22', 'While the earth remaineth, seedtime and harvest, and cold and heat, and summer and winter, and day and night shall not cease.'],
  ['Psalm 92:12', 'The righteous shall flourish like the palm tree: he shall grow like a cedar in Lebanon.'],
  ['Psalm 96:12', 'Let the field be joyful, and all that is therein: then shall all the trees of the wood rejoice'],
  ['Psalm 128:2', 'For thou shalt eat the labour of thine hands: happy shalt thou be, and it shall be well with thee.'],
  ['Proverbs 14:23', 'In all labour there is profit: but the talk of the lips tendeth only to penury.'],
  ['Proverbs 27:18', 'Whoso keepeth the fig tree shall eat the fruit thereof: so he that waiteth on his master shall be honoured.'],
  ['Ecclesiastes 3:1', 'To every thing there is a season, and a time to every purpose under the heaven:'],
  ['Matthew 7:17', 'Even so every good tree bringeth forth good fruit; but a corrupt tree bringeth forth evil fruit.'],
  ['Mark 4:28', 'For the earth bringeth forth fruit of herself; first the blade, then the ear, after that the full corn in the ear.'],
  ['1 Corinthians 3:6', 'I have planted, Apollos watered; but God gave the increase.'],
  ['1 Corinthians 3:9', 'For we are labourers together with God: ye are God’s husbandry, ye are God’s building.'],
  ['Galatians 6:9', 'And let us not be weary in well doing: for in due season we shall reap, if we faint not.'],
  ['Colossians 3:23', 'And whatsoever ye do, do it heartily, as to the Lord, and not unto men;'],
  ['2 Timothy 2:6', 'The husbandman that laboureth must be first partaker of the fruits.'],
];

// "Galatians 6:9" and its words, picked by order number.
export function verseFor(orderId) {
  const [ref, text] = VERSES[Math.abs(Number(orderId) || 0) % VERSES.length];
  return { ref, text };
}
