// IDs are resolved from public username references; these are attributed accounts, not identity verification.
export const creators=[
  {
    "id": "738032286284603392",
    "username": "averyhuffman",
    "name": "Avery Huffman",
    "organization": "Domain",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "469074280768860160",
    "username": "Badake",
    "name": "Badake",
    "organization": "Dynasty Land",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "413445176950800384",
    "username": "BuschLeaguee",
    "name": "Corey Buschlen",
    "organization": "Fantasy Stock Exchange",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "454104336247549952",
    "username": "CarpentierNFL",
    "name": "Cody Carpentier",
    "organization": "Fantasy football",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "78105767030702080",
    "username": "CharlesChillFFB",
    "name": "Scott Conner",
    "organization": "Destination Devy",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "337023694436065280",
    "username": "Dannylad21",
    "name": "Danny McKinnon",
    "organization": "Fantasy Stock Exchange",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "428330181405446144",
    "username": "jjzachariason",
    "name": "JJ Zachariason",
    "organization": "Late-Round",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "713574482182221824",
    "username": "MattyKiwoom",
    "name": "Matty Kiwoom",
    "organization": "PlayerProfiler",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "516422519261388800",
    "username": "mcnutted",
    "name": "Mike",
    "organization": "South Harmon",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "678607117686513664",
    "username": "NathanSchmidt",
    "name": "Nathan Schmidt",
    "organization": "Domain",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "432688897135222784",
    "username": "PatFitz",
    "name": "Pat Fitzmaurice",
    "organization": "FantasyPros",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "301234379164758016",
    "username": "RayGQue",
    "name": "Ray G",
    "organization": "Destination Devy",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "341875577784897536",
    "username": "ShaneSays",
    "name": "Shane",
    "organization": "Destination Devy",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "194909253205499904",
    "username": "sigmundbloomFBG",
    "name": "Sigmund Bloom",
    "organization": "Footballguys",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  },
  {
    "id": "469095120377999360",
    "username": "zaxavage",
    "name": "Zach Savage",
    "organization": "Dynasty Land",
    "attribution": "public_source",
    "sourceUrl": "https://www.reddit.com/r/DynastyFF/comments/1hrjwy1/dynasty_analyst_accountability_based_on_record/"
  }
];
export const creatorIds=creators.map(c=>c.id);
const byId=new Map(creators.map(c=>[c.id,c]));
export const creatorFor=id=>byId.get(id)||null;
export function creatorFilter(value){if(value===undefined||value===false||value==='false')return false;if(value===true||value==='true')return true;throw Error('Invalid creator filter');}
