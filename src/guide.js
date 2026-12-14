// The flag guide: what each flag means and where it came from.
// Keyed by the flag's name in src/quiz.js. `colours` lists what the stripes stand for, top to bottom,
// as [hex, meaning]. `means` says what the identity or flag stands for, in a sentence or two; every flag needs it.
// `about` is optional: the flag's own story. Leave `by` or `year` out when nobody is sure who made a flag or when.
// Many of these flags were first shared on blogs and Tumblr, so their designers are often only known by a username.
import { FLAGS, svg } from './quiz.js';

const INFO = {
  'Rainbow pride': {
    by: 'Gilbert Baker', year: 1978,
    means: 'The whole LGBTQ+ community: lesbian, gay, bi, trans, queer, and everyone else who isn\'t straight or cisgender.',
    about: 'The best-known symbol of LGBTQ+ pride. Harvey Milk asked artist Gilbert Baker for a symbol for the community, and the first rainbow flags flew at San Francisco\'s Gay Freedom Day in June 1978. The six-stripe version has been the usual one since 1979.',
    colours: [['E40303', 'Life'], ['FF8C00', 'Healing'], ['FFED00', 'Sunlight'], ['008026', 'Nature'], ['004CFF', 'Serenity and harmony'], ['732982', 'Spirit']],
    fact: 'Baker never trademarked the rainbow flag. He wanted it to be free for everyone to use.',
  },
  'Progress pride': {
    by: 'Daniel Quasar', year: 2018,
    means: 'The whole LGBTQ+ community, with trans people and queer people of colour shown on purpose.',
    about: 'A redesign of the rainbow flag with a chevron on the hoist side. The chevron points right to show forward movement, while sitting along the left edge to show that there\'s still progress to be made.',
    colours: [['000000', 'People lost to AIDS, and those living with it'], ['784F17', 'Queer people of colour'], ['5BCEFA', 'Trans people (from the trans flag)'], ['F5A9B8', 'Trans people (from the trans flag)'], ['FFFFFF', 'Trans and non-binary people (from the trans flag)']],
    fact: 'In 2021 Valentino Vecchietti added the intersex flag\'s yellow and purple circle to the chevron, making the intersex-inclusive progress flag.',
  },
  'Philadelphia pride': {
    by: 'City of Philadelphia', year: 2017,
    means: 'The whole LGBTQ+ community, with Black and brown LGBTQ+ people made visible.',
    about: 'Made for Philadelphia\'s "More Color More Pride" campaign. It adds black and brown stripes to the top of the rainbow to stand up for Black and brown LGBTQ+ people, after racism in the city\'s gay village was reported.',
    colours: [['000000', 'Black LGBTQ+ people'], ['784F17', 'Brown LGBTQ+ people']],
  },
  'Original 8-stripe rainbow': {
    by: 'Gilbert Baker', year: 1978,
    means: 'The whole LGBTQ+ community. It\'s the very first version of the rainbow flag.',
    about: 'Baker\'s first design had eight stripes, each with its own meaning. Hot pink was hard to get as fabric, so it was dropped first. Turquoise went in 1979 so the flag could be split evenly down both sides of a street.',
    colours: [['FF69B4', 'Sex'], ['FF0000', 'Life'], ['FF8E00', 'Healing'], ['FFFF00', 'Sunlight'], ['008E00', 'Nature'], ['00C0C0', 'Magic and art'], ['400098', 'Serenity'], ['8E008E', 'Spirit']],
  },
  'Lesbian': {
    by: 'Emily Gwen', year: 2018,
    means: 'Lesbians are women who love women: they\'re attracted to other women. Some non-binary people who love women call themselves lesbians too.',
    about: 'The "sunset" lesbian flag. Emily Gwen first shared a seven-stripe version, and this five-stripe version is the one most people fly. It replaced an older pink "lipstick" flag that many lesbians felt didn\'t represent them.',
    colours: [['D52D00', 'Gender non-conformity'], ['FF9A56', 'Community'], ['FFFFFF', 'Unique relationships to womanhood'], ['D362A4', 'Serenity and peace'], ['A30262', 'Femininity']],
  },
  'Gay men (MLM)': {
    year: 2019,
    means: 'Gay men are men who love men. The flag is for all men who love men (MLM), including bi and pan men, and trans and non-binary men.',
    about: 'Shared online in 2019. It\'s sometimes called the Vincian flag, after the painter Leonardo da Vinci.',
    colours: [['078D70', 'Community'], ['26CEAA', 'Healing'], ['98E8C1', 'Joy'], ['FFFFFF', 'Gender non-conforming, trans and non-binary men'], ['7BADE2', 'Pure love'], ['5049CC', 'Fortitude'], ['3D1A78', 'Diversity']],
  },
  'Bisexual': {
    by: 'Michael Page', year: 1998,
    means: 'Bisexual (bi) people are attracted to more than one gender.',
    about: 'Made to give bisexual people a symbol of their own, and to make the community more visible both inside and outside the wider LGBTQ+ community. It was unveiled at BiCafe\'s first birthday party.',
    colours: [['D60270', 'Attraction to the same gender'], ['9B4F96', 'Attraction to more than one gender'], ['0038A8', 'Attraction to different genders']],
    fact: 'Page explained that the purple blends into the pink and blue, just as bi people can blend into both the gay and lesbian and the straight communities.',
  },
  'Pansexual': {
    year: 2010,
    means: 'Pansexual (pan) people can be attracted to people of any gender. For many, gender doesn\'t play a part in who they\'re attracted to.',
    about: 'Shared online around 2010. It was made partly to show how pansexuality is different from bisexuality.',
    colours: [['FF218C', 'Attraction to women'], ['FFD800', 'Attraction to non-binary people and other genders'], ['21B1FF', 'Attraction to men']],
  },
  'Asexual': {
    by: 'AVEN (the Asexual Visibility and Education Network)', year: 2010,
    means: 'Asexual (ace) people feel little or no sexual attraction to anyone.',
    about: 'Chosen in 2010 after a community vote run by AVEN members. Ace people can still fall in love and have relationships.',
    colours: [['000000', 'Asexuality'], ['A3A3A3', 'Grey-asexuality and demisexuality'], ['FFFFFF', 'Non-asexual partners and allies'], ['800080', 'Community']],
    fact: 'Some ace people wear a black ring on the middle finger of their right hand as a quieter sign.',
  },
  'Aromantic': {
    by: 'Cameron Whimsy', year: 2014,
    means: 'Aromantic (aro) people feel little or no romantic attraction to anyone.',
    about: 'Green was picked because it\'s the opposite of red, the colour of romance.',
    colours: [['3DA542', 'Aromanticism'], ['A7D379', 'The aromantic spectrum'], ['FFFFFF', 'Platonic and aesthetic attraction, and queerplatonic relationships'], ['A9A9A9', 'Grey-aromantic and demiromantic people'], ['000000', 'The sexuality spectrum']],
  },
  'Aroace': {
    means: 'Aroace people are both aromantic and asexual: they feel little or no romantic or sexual attraction.',

    colours: [['E28C00', 'Aromanticism'], ['ECCD00', 'Love and relationships that aren\'t romantic or sexual'], ['62AEDC', 'Asexuality']],
  },
  'Demisexual': {
    means: 'Demisexual people only feel sexual attraction to someone after forming a close emotional bond with them.',
    about: 'The flag uses the asexual flag\'s colours, as demisexuality sits on the ace spectrum.',
    colours: [['000000', 'Asexuality (the triangle)'], ['D2D2D2', 'Grey-asexuality and demisexuality'], ['FFFFFF', 'Sexuality'], ['6E0070', 'Community']],
  },
  'Graysexual': {
    means: 'Graysexual (grey-ace) people feel sexual attraction rarely, weakly or only sometimes: somewhere in the "grey area" between asexual and allosexual.',

    colours: [['740194', 'Asexuality'], ['AEB1AA', 'The grey area between'], ['FFFFFF', 'Allosexuality (feeling sexual attraction)']],
  },
  'Polysexual': {
    means: 'Polysexual people are attracted to many, but not necessarily all, genders.',

    colours: [['F714BA', 'Attraction to women'], ['01D66A', 'Attraction to non-binary people'], ['1594F6', 'Attraction to men']],
  },
  'Omnisexual': {
    means: 'Omnisexual people are attracted to all genders, and unlike many pansexual people, gender can still play a part in who they\'re attracted to.',

    colours: [['FE9ACE', 'Attraction to women and femininity'], ['200044', 'Attraction to people outside the binary'], ['8EA6FF', 'Attraction to men and masculinity']],
  },
  'Abrosexual': {
    means: 'Abrosexual people have a sexuality that changes over time.',
    about: 'The flag fades from green to pink to show that fluidity.',
    colours: [['75CA91', 'Fluidity'], ['FFFFFF', 'Change'], ['DA446C', 'Fluidity']],
  },
  'Transgender': {
    by: 'Monica Helms', year: 1999,
    means: 'Transgender (trans) people have a gender that\'s different from the one they were given at birth.',
    about: 'Monica Helms, a trans woman and US Navy veteran, designed it in 1999. It was first flown at a pride parade in Phoenix, Arizona, in 2000.',
    colours: [['5BCEFA', 'The traditional colour for baby boys'], ['F5A9B8', 'The traditional colour for baby girls'], ['FFFFFF', 'Intersex people, people who are transitioning, and people with a neutral or undefined gender']],
    fact: 'Helms made it symmetrical, so it\'s right whichever way up you fly it, a sign of trans people finding what\'s right in their own lives.',
  },
  'Non-binary': {
    by: 'Kye Rowan', year: 2014,
    means: 'Non-binary (enby) people have a gender that isn\'t only man or only woman.',
    about: 'Kye Rowan made the flag for people who felt the genderqueer flag didn\'t represent them.',
    colours: [['FCF434', 'Genders outside the binary'], ['FFFFFF', 'People with many or all genders'], ['9C59D1', 'People whose gender is a mix of male and female'], ['2C2C2C', 'People without a gender']],
  },
  'Genderfluid': {
    by: 'JJ Poole', year: 2012,
    means: 'Genderfluid people have a gender that changes over time.',
    about: 'The flag covers the whole range, from femininity to masculinity and everything in between.',
    colours: [['FF76A4', 'Femininity'], ['FFFFFF', 'Lack of gender'], ['C011D7', 'A mix of masculinity and femininity'], ['000000', 'All other genders'], ['2F3CBE', 'Masculinity']],
  },
  'Genderqueer': {
    by: 'Marilyn Roxie', year: 2011,
    means: 'Genderqueer is an umbrella term for people whose gender doesn\'t fit the usual norms of man and woman.',
    about: 'Marilyn Roxie\'s design is one of the oldest flags for people outside the gender binary.',
    colours: [['B57EDC', 'Androgyny (a mix of the pink and blue)'], ['FFFFFF', 'Agender identities'], ['4A8123', 'Genders outside the binary (the opposite of lavender)']],
  },
  'Agender': {
    by: 'Salem X', year: 2014,
    means: 'Agender people have no gender, or feel neutral about it.',
    about: 'The flag is symmetrical, like the trans flag.',
    colours: [['000000', 'Absence of gender'], ['BCC4C7', 'Semi-genderlessness'], ['B8F483', 'Non-binary genders']],
  },
  'Bigender': {
    means: 'Bigender people have two genders, either at once or moving between them.',

    colours: [['C479A2', 'Femininity'], ['D6C7E8', 'A mix of genders'], ['FFFFFF', 'Moving between genders'], ['6D82D1', 'Masculinity']],
  },
  'Demiboy': {
    means: 'A demiboy partly, but not wholly, identifies as a boy or man.',
    about: 'Its sister flag is the demigirl flag, with pink in place of blue.',
    colours: [['7F7F7F', 'Partial connection to gender'], ['9DD7EA', 'Being partly a boy or man'], ['FFFFFF', 'Non-binary genders']],
  },
  'Demigirl': {
    means: 'A demigirl partly, but not wholly, identifies as a girl or woman.',
    about: 'Its sister flag is the demiboy flag, with blue in place of pink.',
    colours: [['7F7F7F', 'Partial connection to gender'], ['FDADC8', 'Being partly a girl or woman'], ['FFFFFF', 'Non-binary genders']],
  },
  'Androgyne': {
    means: 'Androgyne people have a gender that\'s both masculine and feminine, or somewhere in between.',

    colours: [['FE007F', 'Femininity'], ['9832FF', 'A blend of the two'], ['00B8E7', 'Masculinity']],
  },
  'Pangender': {
    means: 'Pangender people experience many, or all, genders.',
    about: 'Its soft pastels are meant to blend into each other.',
    colours: [['FFF798', 'Many genders'], ['FEDDCD', 'Many genders'], ['FFFFFF', 'All genders together']],
  },
  'Neutrois': {
    means: 'Neutrois people have a neutral or null gender. It\'s one of the identities under the non-binary umbrella.',

    colours: [['FFFFFF', 'Neutrality'], ['1F9F00', 'Non-binary genders'], ['000000', 'Absence of gender']],
  },
  'Intersex': {
    by: 'Morgan Carpenter (Intersex Human Rights Australia)', year: 2013,
    means: 'Intersex people are born with sex characteristics, like chromosomes, hormones or anatomy, that don\'t fit typical ideas of male or female bodies.',
    about: 'Intersex groups estimate that up to 1.7% of people are born with intersex traits.',
    colours: [['FFD800', 'Free from gender associations'], ['7902AA', 'Wholeness and completeness: the circle, unbroken and unornamented']],
    fact: 'Yellow and purple were picked because they aren\'t seen as "boy" or "girl" colours.',
  },
};

const SET_NAMES = { s: 'Sexuality & romance', g: 'Gender & sex', c: 'Rainbow & community' };
export const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Everything the guide page shows. The quiz itself never sends this.
export const GUIDE = FLAGS.map(f => ({
  slug: slug(f.name), name: f.name, set: f.set, setName: SET_NAMES[f.set], aliases: f.aliases,
  svg: svg(f), ...INFO[f.name],
}));
