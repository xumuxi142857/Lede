from __future__ import annotations

import re

# Ordered from most specific to broader venue phrase matches.
VENUE_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"findings of .*empirical methods in natural language processing|\bfindings of emnlp\b", re.I), "EMNLP Findings"),
    (re.compile(r"findings of .*association for computational linguistics|\bfindings of acl\b", re.I), "ACL Findings"),
    (re.compile(r"findings of .*north american chapter|\bfindings of naacl\b", re.I), "NAACL Findings"),
    (re.compile(r"findings of .*european chapter|\bfindings of eacl\b", re.I), "EACL Findings"),
    (re.compile(r"empirical methods in natural language processing|\bemnlp\b", re.I), "EMNLP"),
    (re.compile(r"north american chapter of the association for computational linguistics|\bnaacl\b", re.I), "NAACL"),
    (re.compile(r"european chapter of the association for computational linguistics|\beacl\b", re.I), "EACL"),
    (re.compile(r"transactions of the association for computational linguistics|\btacl\b", re.I), "TACL"),
    (re.compile(r"association for computational linguistics|\bacl\b", re.I), "ACL"),
    (re.compile(r"computational linguistics\b.*\bcoling\b|international conference on computational linguistics|\bcoling\b", re.I), "COLING"),
    (re.compile(r"language resources and evaluation|\blrec\b", re.I), "LREC"),
    (re.compile(r"neural information processing systems|\bneurips\b|\bnips\b", re.I), "NeurIPS"),
    (re.compile(r"international conference on machine learning|\bicml\b", re.I), "ICML"),
    (re.compile(r"international conference on learning representations|\biclr\b", re.I), "ICLR"),
    (re.compile(r"journal of machine learning research|\bjmlr\b", re.I), "JMLR"),
    (re.compile(r"computer vision and pattern recognition|\bcvpr\b", re.I), "CVPR"),
    (re.compile(r"international conference on computer vision|\biccv\b", re.I), "ICCV"),
    (re.compile(r"european conference on computer vision|\beccv\b", re.I), "ECCV"),
    (re.compile(r"pattern analysis and machine intelligence|\btpami\b", re.I), "TPAMI"),
    (re.compile(r"international journal of computer vision|\bijcv\b", re.I), "IJCV"),
    (re.compile(r"aaai conference on artificial intelligence|\baaai\b", re.I), "AAAI"),
    (re.compile(r"international joint conference on artificial intelligence|\bijcai\b", re.I), "IJCAI"),
    (re.compile(r"acm international conference on multimedia|\bacm mm\b|\bmm\s*['’]?\d{2}\b", re.I), "ACM MM"),
    (re.compile(r"ieee transactions on affective computing|\bt-?affc\b|\btaffc\b", re.I), "T-AFFC"),
    (re.compile(r"affective computing and intelligent interaction|\bacii\b", re.I), "ACII"),
    (re.compile(r"ieee transactions on multimedia|\btmm\b", re.I), "TMM"),
    (re.compile(r"ieee(?:/acm)? transactions on audio, speech,? and language processing|\btaslp\b", re.I), "TASLP"),
    (re.compile(r"ieee transactions on image processing|\btip\b", re.I), "TIP"),
    (re.compile(r"ieee transactions on knowledge and data engineering|\btkde\b", re.I), "TKDE"),
    (re.compile(r"ieee transactions on neural networks and learning systems|\btnnls\b", re.I), "TNNLS"),
    (re.compile(r"acoustics, speech,? and signal processing|\bicassp\b", re.I), "ICASSP"),
    (re.compile(r"\binterspeech\b", re.I), "INTERSPEECH"),
    (re.compile(r"multimodal interaction|\bicmi\b", re.I), "ICMI"),
    (re.compile(r"\binformation fusion\b", re.I), "Inf. Fusion"),
    (re.compile(r"\bknowledge-based systems\b", re.I), "KBS"),
    (re.compile(r"\bneurocomputing\b", re.I), "Neurocomputing"),
    (re.compile(r"\bpattern recognition\b", re.I), "PR"),
    (re.compile(r"research and development in information retrieval|\bsigir\b", re.I), "SIGIR"),
    (re.compile(r"knowledge discovery and data mining|\bkdd\b|\bsigkdd\b", re.I), "KDD"),
    (re.compile(r"the web conference|\bwww\b", re.I), "WWW"),
    (re.compile(r"very large data bases|\bvldb\b|\bpvldb\b", re.I), "VLDB"),
    (re.compile(r"management of data|\bsigmod\b", re.I), "SIGMOD"),
    (re.compile(r"human factors in computing systems|\bchi\b", re.I), "CHI"),
    (re.compile(r"\bnature communications\b", re.I), "Nat. Commun."),
    (re.compile(r"\bnature machine intelligence\b", re.I), "Nat. Mach. Intell."),
    (re.compile(r"^nature$", re.I), "Nature"),
    (re.compile(r"^science$", re.I), "Science"),
    (re.compile(r"\baistats\b|artificial intelligence and statistics", re.I), "AISTATS"),
    (re.compile(r"uncertainty in artificial intelligence|\buai\b", re.I), "UAI"),
    (re.compile(r"web search and data mining|\bwsdm\b", re.I), "WSDM"),
    (re.compile(r"information and knowledge management|\bcikm\b", re.I), "CIKM"),
    (re.compile(r"conference on robot learning|\bcorl\b", re.I), "CoRL"),
    (re.compile(r"international conference on robotics and automation|\bicra\b", re.I), "ICRA"),
    (re.compile(r"\barxiv\b|corr\b", re.I), "arXiv"),
)


def match_known_venue(text: str) -> str:
    """Return canonical venue abbreviation if text explicitly matches a known venue pattern."""
    cleaned = " ".join((text or "").split()).strip()
    if not cleaned:
        return ""
    for pattern, short in VENUE_PATTERNS:
        if pattern.search(cleaned):
            return short
    return ""


def derive_venue_short(venue: str) -> str:
    cleaned = " ".join(venue.split()).strip()
    if not cleaned:
        return ""
    for pattern, short in VENUE_PATTERNS:
        if pattern.search(cleaned):
            return short
    if len(cleaned) <= 18:
        return cleaned
    return cleaned[:17].rstrip() + "…"
