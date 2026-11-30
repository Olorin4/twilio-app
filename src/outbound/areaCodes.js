// NANP area code -> IANA time zone for US and Canada geographic codes in
// service (including US territories). Written from knowledge of the NANPA and
// CRTC assignments, not generated from a feed: verify against nationalnanpa.com
// before relying on a specific code. Each code is placed in the zone that holds
// most of its population. Overlays not yet confirmed in service (327, 464, 730)
// are left out on purpose; a missing code falls to the unknown rule in
// quietHours.js (11 AM-9 PM Eastern). That rule exists for codes that may be
// new US/Canada codes; non-geographic and foreign ranges are refused instead
// (see isNonUsCanadaCode).
//
// 867 (Yukon, NWT, Nunavut) is deliberately absent: its territories sit in
// different zones, so it uses the unknown rule too.
//
// Non-US/Canada and non-geographic codes are NOT listed here; see
// NON_US_CANADA_CODES below.
//
const ZONE_CODES = {
  "America/New_York": `
    201 202 203 207 212 215 216 220 223 227 229 231 234 239 240 248 252 260 267
    269 272 276 301 302 304 305 313 315 317 321 324 326 329 330 332 336 339 347
    351 352 380 386 401 404 407 410 412 413 419 423 434 440 443 445 463 470 475
    478 484 502 508 513 516 517 518 540 551 561 567 570 571 574 582 585 586 603
    606 607 609 610 614 616 617 631 640 645 646 656 667 678 679 680 681 686 689
    703 704 706 716 717 718 724 727 728 732 734 740 743 754 757 762 765 770 771
    772 774 781 786 802 803 804 810 812 813 814 828 835 838 839 843 845 848 854
    856 857 859 860 862 863 864 865 878 904 906 908 910 912 914 917 919 929 930
    934 937 941 943 947 948 954 959 973 978 980 984 989
  `,
  "America/Chicago": `
    346 205 210 214 217 218 219 224 225 228 251 254 256 262 270 274 281 308 309 312
    314 316 318 319 320 325 331 334 337 361 364 402 405 409 414 417 430 432 448
    469 479 501 504 507 512 515 531 534 539 557 563 572 573 580 601 605 608 612
    615 618 620 629 630 636 641 651 659 660 662 682 701 708 712 713 715 726 731
    737 763 769 773 779 785 806 815 816 817 830 832 847 850 870 872 901 903 913
    918 920 931 936 938 940 945 952 956 972 975 979 985
  `,
  "America/Denver": `
    303 307 385 406 435 505 575 719 720 801 915 970 983
  `,
  "America/Boise": `208 986`,
  "America/Phoenix": `480 520 602 623 928`,
  "America/Los_Angeles": `
    206 209 213 253 279 310 323 341 350 360 369 408 415 424 425 442 458 503 509
    510 530 541 559 562 564 619 626 628 650 657 661 669 702 707 714 725 747 760
    775 805 818 820 831 840 858 909 916 925 949 951 971
  `,
  "America/Anchorage": `907`,
  "Pacific/Honolulu": `808`,
  "America/Puerto_Rico": `787 939`,
  "America/St_Thomas": `340`,
  "Pacific/Guam": `671`,
  "Pacific/Saipan": `670`,
  "Pacific/Pago_Pago": `684`,
  // Canada
  "America/Toronto": `
    226 249 263 289 343 354 365 367 416 418 437 438 450 468 514 519 548 579 581
    613 647 683 705 742 753 807 819 873 905
  `,
  "America/Winnipeg": `204 431 584`,
  "America/Regina": `306 474 639`,
  "America/Edmonton": `358 368 403 587 780 825`,
  "America/Vancouver": `236 250 257 604 672 778`,
  "America/Halifax": `506 782 902`,
  "America/St_Johns": `709 879`,
};

const AREA_CODE_ZONES = {};
for (const [zone, list] of Object.entries(ZONE_CODES)) {
  for (const token of list.split(/\s+/).filter(Boolean)) {
    AREA_CODE_ZONES[token] = zone;
  }
}

// Codes that are not US or Canada geographic numbers: other NANP countries
// (Caribbean, Bermuda) and non-geographic or premium-rate ranges. Denied by
// pattern, not by listing, so unlisted members of a range are refused too.
// Checked only after the table lookup. Whole first digits are never denied
// (except 0 and 1), because new US/Canada geographic codes keep appearing.
const FOREIGN_NANP_CODES = new Set(
  `242 246 264 268 284 345 441 473 649 658 664 721 758 767 784 809 829 849 868 869 876`.split(
    /\s+/,
  ),
);

const NON_GEOGRAPHIC_PATTERNS = [
  /^[01]/, // never valid as an area code
  /^.11$/, // N11 service codes
  /^.9./, // N9X: reserved for expansion, none in service
  /^8(\d)\1$/, // toll-free 8NN with equal last digits
  /^88\d$/, // 880-889
  /^5(\d)\1$/, // 5NN with equal last digits: 500, 522, 533, 544, 555, ...
  /^52[1-9]$/, // 521-529 (520 is Tucson); 52X personal/M2M
  /^53[23]$/, // 532, 533 (530, 531, 534, 539 are geographic)
  /^(600|700|710|900)$/,
];

function isNonUsCanadaCode(code) {
  return (
    FOREIGN_NANP_CODES.has(code) ||
    NON_GEOGRAPHIC_PATTERNS.some((re) => re.test(code))
  );
}

module.exports = { AREA_CODE_ZONES, isNonUsCanadaCode };
