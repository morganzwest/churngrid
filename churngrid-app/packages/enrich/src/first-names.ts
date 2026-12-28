/** First names that are common in the UK, from every part of the world that people here have their names from. */
export const FIRST_NAMES = new Set(
  `aaron abbie abby abdul abdullah abigail abu adam adele adnan adrian ahmed aidan aimee aisha akash alan alana alastair
  albert alec alex alexa alexander alexandra alexis alfie alfred ali alice alicia alina alisha alison alistair allan
  allison ally alyssa amanda amar amber amelia amelie amina amir amit amrit amy ana anastasia andre andrea andreea
  andrei andrew andy aneesa angela angus anika anil anisha anita anjali ann anna annabel anne annette annie anthony
  antonia antonio anya april archie aria ariana arjun arthur arun asad asha ashley ashok asif asma astrid ava ayesha
  barbara barry bartosz beata beatrice beatrix becca becky belinda ben benjamin bernadette bernard beth bethan bethany
  betty beverley bhavna bianca bilal bill billy blake bob bobby bogdan bradley brandon brenda brendan brett brian
  bridget brooke bruce bryan bryony caitlin callum calum cameron camilla cara carl carla carlos carly carmen carol
  caroline carolyn carrie catherine cathy cecilia celia ceri chantelle charlene charles charlie charlotte chelsea
  cheryl chloe chris christian christina christine christopher ciara claire clara clare claudia clive colin connor
  conor courtney craig cristina curtis cynthia daisy dale damian dan dana daniel daniela danielle danny daphne darcy
  darren dave david dawn dean debbie deborah declan deepa deepak demi denis denise dennis derek dev diana diane diego
  dilip dimitri dinesh dionne dipak dominic dominik donald donna dora doreen doris dorothy doug douglas duncan dylan
  eddie edith edward edwin eileen elaine eleanor elena eli elias elif elizabeth ella ellen ellie elliot elliott elsie
  emil emily emma emmanuel eric erica erin esme esther ethan eugene eva eve evelyn ewa ewan faisal faith farah farhan
  fatima felicity felix fiona fletcher florence frances francesca francis frank fraser fred freddie freya gabriel
  gabriela gabrielle gareth garry gary gavin gemma geoff geoffrey george georgia georgina gerald gerard gillian gina
  giovanni giulia glen glenn gloria gordon grace graeme graham grant greg gregory gurpreet guy gwen habib hana hannah
  haris harley harold harpreet harriet harrison harry harvey hasan hassan hayden hayley hazel heather hector heidi
  helen helena henrietta henry hilary holly hope howard hugh hugo hussain ian ibrahim ieuan imogen imran ines ingrid
  ioana iona irene iris isaac isabel isabella isabelle isla ismail iwan ivan ivy jack jackie jackson jacob jacqueline
  jade jaime jake jakub james jamie jan jane janet janice jared jasmin jasmine jason jasper jay jayne jean jeff jeffrey
  jemima jemma jen jenna jennifer jenny jeremy jerry jess jessica jessie jill jim jimmy jo joan joanna joanne jodie joe
  joel john johnny jon jonathan jordan jorge jose joseph josephine josh joshua joy joyce juan judith judy julia julian
  julie juliet june justin justyna kai kamal kamila karen karim karl karolina kasia kate katarzyna kate katherine
  kathleen kathryn kathy katie katy kavita kay kayleigh keeley keith kelly kelvin ken kenneth kenny kerry kevin khalid
  kian kieran kim kimberley kiran kirsten kirsty kishan klaudia krishna kristina krzysztof kumar kyle lakshmi lara
  laura lauren laurence lawrence layla leah leanne lee leila lena leo leon leonard leroy lesley leslie lewis lexi liam
  lily linda lindsay lindsey lisa liz lloyd logan lola lorraine lottie louis louisa louise lucas lucia lucy luis lukasz
  luke lydia lynda lynn lynne mabel maciej maddie madeleine madison magdalena maggie mahmood malcolm malgorzata mandy
  manish manuel marc marcel marcia marcin marco marcus margaret maria mariam marian marie marina mario marion mark
  marta martha martin martyn mary maryam mason mateusz matilda matt matthew maureen maurice max maya megan mehmet mei
  mel melanie melissa mercedes mia michael michal michele michelle miguel mike mila millie milly miriam mo mohamed
  mohammad mohammed moira mollie molly monica monika morag muhammad mustafa myra nadeem nadia nancy naomi nasir
  natalia natalie natasha nathan nathaniel naveed neha neil nia niall niamh nicholas nick nicky nicola nicole nigel
  nikhil nikita nikki nina nisha noah noel nora norman oksana oliver olivia ollie omar oscar osman owain owen paige pam
  pamela parveen pat patricia patrick paul paula pauline pavel pawel pedro penelope penny pete peter petra phil philip
  philippa phillip phoebe phyllis pippa piotr polly poppy pradeep prakash pranav priya quentin rachael rachel raj
  rajesh rakesh ralph ramesh rani rashid ravi ray raymond rebecca reece reena rekha renata rhian rhiannon rhys ricardo
  richard rick ricky rita rob robbie robert roberta roberto robin rod rodney roger rohan rohit roland ron ronald ronnie
  rory rosa rose rosemary rosie ross rowan roy ruby rupert russell ruth ryan sabrina sadia saeed safiya sahil saira
  sally salma sam samantha samina samir samuel sana sandeep sandra sanjay sara sarah sasha saskia scarlett scott sean
  sebastian selina serena shabana shaheen shannon sharon shaun sheila shelley sheryl shirley shivani shreya sian sidney
  siobhan simon simone sofia sonia sonya sophia sophie stacey stan stanley stefan stella stephanie stephen steve steven
  stewart stuart sue suki sunil sunita suresh susan susanna suzanne sylvia tahir tamara tamsin tania tanya tara tariq
  tasha ted teresa terence terry tess thea theo theresa thomas tiffany tim timothy tina toby todd tom tomasz tommy toni
  tony tracey tracy trevor trish tristan tyler una usman valerie vanessa vera verity veronica vicky victor victoria
  vijay vikram vincent violet viv vivian vivien wayne wendy wesley wei will william willow winston xavier yasmin
  yasmine yolanda yusuf yvette yvonne zac zach zachary zahra zain zainab zara zoe zofia zuzanna`.split(/\s+/),
);
/** Names that are ordinary words too. Those count only with a capital. */
export const WORDS_TOO = new Set(
  `ally amber april aria ash bill blake bob brook carol chase christian curtis daisy dale dan dana dawn dean dev don eve
  faith frank fraser gene glen grace grant guy harley hazel heather holly hope iris ivy jack jade jan jasmine jasper jay
  jean jerry jim jo joy june kay ken kim lee leo lily logan lola major mark marina mason max may mei mel melody mercedes
  mike millie mo nick noel olive pam pat penny petra pippa polly poppy ray rob robin rod roman rose rosemary rowan ruby
  sally sam sandy sky stan sue summer ted todd tony tom una vera verity victor violet will willow wade miles`.split(
    /\s+/,
  ),
);
