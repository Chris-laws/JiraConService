/**
 * RetrievalPlus. Nur Suche, keine Änderungen an Abdeckung, Urteil oder Rechten.
 * Inputs stets aus ovDocTable_ (Rechte, Quellen, Delta, Ausschlüsse).
 * E0 behält seine Suchkanäle, 100er Pool und die Gemini-Listenstufe.
 */
function rpMode_(opts) {
  if (opts.retrievalMode) return opts.retrievalMode;
  if (opts.ov !== undefined) return 'base'; // die bestehenden Versuchsarme bleiben reproduzierbar
  return String(PropertiesService.getScriptProperties().getProperty('RETRIEVAL_MODE') || 'plus').toLowerCase() === 'base' ? 'base' : 'plus';
}
function rpNamed_(text) {
  return distinct_((String(text || '').toUpperCase().match(RAG_KEY_) || []).map(function (k) { return 'jira:' + k; }));
}

// Titelwort und Suchwort vergleichen. Exakt, Kompositum oder robuste Zeichen-Trigramme.
// Keine installierten Wörterbücher, kein Einlernen aus den Testfällen.
function rpGrams_(w) {
  var grams = new Set();
  for (var i = 0; i + 2 < w.length; i++) grams.add(w.slice(i,i+3));
  return grams;
}
function rpWord_(word, query, grams) {
  if (word === query) return 1;
  var s = word.length < query.length ? word : query, l = word.length < query.length ? query : word;
  if (s.length < 4 || /\d/.test(l)) return 0;
  if ((s.length >= 6 || (s.length === 5 && l.length <= 10)) && l.indexOf(s) >= 0) return 0.81;
  if (s.length < 6 || s.length < l.length * 0.72) return 0;
  var inter = 0, seen = new Set();
  for (var i=0; i+2<word.length; i++) {
    var g=word.slice(i,i+3);
    if (!seen.has(g) && grams.has(g)) inter++;
    seen.add(g);
  }
  var dice = 2*inter / (grams.size + seen.size);
  return dice >= 0.64 ? 0.86 * dice : 0;
}

// Kennungen (z.B. Länder) gehen sonst in der Stammwortbildung verloren.
// Nur Großschreibung, nur ganze Wörter. Akronyme müssen aus echten Wortfolgen
// im Titel ableitbar sein. Keine manuelle Liste von Testbegriffen.
function rpForms_(text, withShorts, english) {
  var full=normalizeText(text).match(/[a-z0-9]+/g) || [];
  var words=full.filter(function (w) {return w.length>=3 && !stopSet_()[w];});
  var compounds=new Set(), abbreviations=new Set();
  for (var i=0;i<words.length;i++) {
    var phrase=words[i];
    for (var j=i+1;j<Math.min(i+3,words.length);j++) {
      phrase+=words[j];
      if (phrase.length>=8) compounds.add(english?enRoot_(phrase):stem_(phrase));
    }
  }
  if (withShorts) for (var a=0;a<full.length;a++) {
    var initials=full[a][0];
    for (var b=a+1;b<Math.min(a+5,full.length);b++) {
      initials+=full[b][0]; if (initials.length>=3) abbreviations.add(initials);
    }
  }
  return {full:full,joined:compounds,shorts:abbreviations,
    codes:distinct_((String(text).match(/\b[A-Z][A-Z0-9]{1,5}\b/g)||[]).map(function (w) { return w.toLowerCase(); }))};
}

// Seltene Begriffe zählen stärker. Die DF wird ausschließlich aus erlaubten Titeln
// ermittelt. Termwerte werden pro Anfrage einmal je unterschiedlichem Wort bestimmt.
function enTitleRank_(title,i) {
  if(!title.english) return i;
  // A tie must not turn a lexicographic document ID into evidence.
  while(i>0 && title.scores.get(title.keys[i])===title.scores.get(title.keys[i-1])) i--;
  return i;
}
function rpTitles_(table, text, english) {
  var tokenize=english?enTerms_:tokens;
  var q = distinct_(tokenize(text)).filter(function (x) { return x.length >= 3; }).slice(0,32);
  var grams = q.map(rpGrams_), postings = new Map(), df = q.map(function () { return 0; });
  var scored = [], scores = new Map(), evidence=new Set(), forms=rpForms_(String(text).slice(0,2000),false,english);
  if (!q.length && !forms.codes.length) return { keys:[], scores:scores, evidence:evidence };
  var needShorts=forms.codes.some(function (w) {return w.length>=3;});
  table.keys.forEach(function (k) {
    var a = table.at[k], title = a.seg.view.meta().title[a.i], words = tokenize(String(title || '').slice(0,300)), best = new Map();
    words.forEach(function (w,pos) {
      if (w.length < 3) return;
      var matches = postings.get(w);
      if (!matches) {
        matches = [];
        for (var j=0;j<q.length;j++) {
          var s = rpWord_(w,q[j],grams[j]);
          if (s) matches.push([j,s]);
        }
        postings.set(w,matches);
      }
      matches.forEach(function (p) {
        var old = best.get(p[0]);
        if (!old || old[0]<p[1]) best.set(p[0],[p[1],pos]);
      });
    });
    var special=0, code=0;
    var doc=rpForms_(String(title || '').slice(0,300),needShorts,english);
    forms.codes.forEach(function (w) {
      if (doc.full.indexOf(w)>=0) {
        code+=1;
        // Dieselbe Zeichenfolge darf nicht ein zweites Mal als Sachbegriff zählen.
        var qi=q.indexOf(english?enRoot_(w):stem_(w)); if (qi>=0) best.delete(qi);
      }
      else if (w.length>=3 && doc.shorts.has(w)) special+=1;
    });
    words.forEach(function (w) { if (forms.joined.has(w)) special+=1; });
    q.forEach(function (w) { if (doc.joined.has(w)) special+=1; });
    if (best.size || special || code) {
      best.forEach(function (v,i) { df[i]++; });
      scored.push([k,best,words.length,special,code]);
    }
  });
  var idf = df.map(function (n) { return 1 + Math.log((table.keys.length+1)/(n+1)); });
  scored.forEach(function (entry) {
    var best=entry[1], sum=0, peak=0, pairs=0;
    best.forEach(function (v,i) {
      var t = idf[i]*v[0];
      peak=Math.max(peak,t); sum+=t;
      if (best.has(i-1) && best.get(i-1)[1]+1===v[1]) pairs++;
    });
    var special=entry[3], code=entry[4];
    if (special || (code && best.size) || (best.size>=2 && peak>=2 && best.size>=q.length*0.45)) evidence.add(entry[0]);
    if (best.size < 2 && !special && !code && peak < 1.65 && q.length > 1) return;
    sum+=special*4.5+code*5;
    scores.set(entry[0],(sum+0.65*pairs) / Math.sqrt(3+entry[2]));
  });
  return {english:english,keys:ovByFusion_(scores).slice(0,40),scores:scores,evidence:evidence};
}

// Hypothesen separat bewahren: DE, EN, Karte und jeder Teil mit eigenem Fundort.
// Die Spur enthält nur Schlüssel, Werte und Abschnittsnummern.
function rpTrack_(bag, found, name) {
  var t = found.trace || {}, src = { name:name, choices:[], evidence:{} };
  ['lex','vec','card'].forEach(function (route) {
    var row = t[route] || {}, list = [];
    Object.keys(row).forEach(function (k) {
      var m = row[k];
      if (m.rank <= OV_DEPTH_) list[m.rank-1] = k;
    });
    list.slice(0,32).forEach(function (k,i) {
      var v = src.evidence[k] || (src.evidence[k]={s:0});
      v.s += (route === 'vec' ? 1.15 : 1)/(5+i);
    });
  });
  src.choices = Object.keys(src.evidence).sort(function (a,b) { return src.evidence[b].s-src.evidence[a].s || ovCmp_(a,b); });
  src.choices.forEach(function (k) {
    var e=src.evidence[k], v=t.vec && t.vec[k], b=t.card && t.card[k];
    if (v) { e.no=v.no; e.vec=v.score; e.rank=v.rank; }
    if (b) e.card=b.score;
  });
  bag.push(src);
}

// Stabile E0-Kandidaten, danach zusätzliche Treffer in freien Plätzen des letzten Gemini-Batches.
// Ein explizit genannter, zugelassener Schlüssel darf als einzige Ausnahme einen Endplatz ersetzen.
function rpPool_(cfg, fused, table, ch, text) {
  var base = cfg.n || OV_GEMINI_TOP_, limit = base;
  if (cfg.fin === 'g' && base > RERANK_BATCH_) {
    var step=RERANK_BATCH_-RERANK_ANCHORS_;
    limit = Math.min(base+12, RERANK_ANCHORS_+Math.ceil((base-RERANK_ANCHORS_)/step)*step);
  }
  var allow=function (k) { return !!table.at[k]; }, named=rpNamed_(text+' '+(ch.original || '')).filter(allow);
  var order=[], seen=new Set(), add=function (k) { if (allow(k) && !seen.has(k)) { seen.add(k); order.push(k); } };
  var english=enLanguage_(text)==='EN';
  var title=rpTitles_(table,english?text:text+' '+(ch.original || ''),english), tracks=ch.tracks || [];
  var lists=[title.keys].concat(tracks.map(function (t) { return t.choices; }));
  var extra = [];
  named.slice(0,base).forEach(add);
  fused.slice(0,base).forEach(add);
  var pos=0;
  while (order.length<limit && pos<12) {
    for (var j=0; j<lists.length && order.length<limit;j++) {
      var key=lists[j][pos];
      if (!key || !allow(key) || seen.has(key)) continue;
      if (j>0 && tracks[j-1].evidence[key].s<0.11) continue;
      add(key); extra.push(key);
    }
    pos++;
  }
  var n=Math.min(order.length,limit);
  fused.forEach(add);
  var head=order.slice(0,n), signal={}, signs={}, titleRanks=new Map();
  title.keys.forEach(function (k,i) { var rank=enTitleRank_(title,i); signs[k]=1/(1+rank/3); titleRanks.set(k,rank); });
  head.forEach(function (k) {
    var strength=0, primary=0, best=null;
    tracks.forEach(function (track) {
      var e=track.evidence[k];
      if (!e) return;
      var weight=track.name==='part'?0.75:track.name==='wishCard'?0.65:1;
      strength+=weight*e.s;
      if (e.no !== undefined && e.no !== null && e.rank<=32 && weight/(3+e.rank)>primary) {
        primary=weight/(3+e.rank); best=e;
      }
    });
    if (best) { ch.no[k]=best.no; signal[k]=best; }
    signs[k]=(signs[k] || 0)+Math.min(1,strength);
  });
  ch.rp={intent:english?enIntent_(text):null,named:new Set(named),signal:signal,titleRanks:titleRanks,titleEvidence:title.evidence,prior:signs};
  return {order:order,n:n,extra:extra};
}

// Relevante Fenster für das Reranking. Die App und das fachliche Urteil erhalten
// immer Originalabschnitte. Zusammenfassungen werden nie als Originalbelege verwendet.
function rpWindow_(body, query, size) {
  var text=String(body || '').replace(/\s+/g,' ').trim();
  if (text.length<=size) return text;
  var best=0, at=0, step=Math.max(80,Math.floor(size/2));
  for (var i=0;i<text.length;i+=step) {
    var pos=Math.min(i,text.length-size), score=0, phrase=0;
    var words=tokens(text.slice(pos,pos+size)), seen=new Set();
    words.forEach(function (w,j) {
      if (!query.has(w)) return;
      if (!seen.has(w)) { seen.add(w); score+=w.length>=6?1.3:1; }
      if (j && query.has(words[j-1])) phrase++;
    });
    score+=Math.min(3,phrase)*0.18;
    if (score>best) { best=score; at=pos; }
    if (pos===text.length-size) break;
  }
  if (at) { var p=text.indexOf(' ',at-1); if (p>=at-1 && p<at+20) at=p+1; }
  return text.slice(at,at+size);
}

function rpLead_(rows,ch,table,text,size) {
  if (!ch.rp) return rows;
  var q=new Set(tokens(text+' '+(ch.original || '')+' '+(ch.parts || []).map(function (p) { return p.text; }).join(' ')));
  var bySeg=new Map(), content={};
  rows.forEach(function (r) {
    var k=r.source+':'+r.doc_id, a=table.at[k];
    if (!a) return;
    if (!bySeg.has(a.seg)) bySeg.set(a.seg,[]);
    bySeg.get(a.seg).push(k);
  });
  bySeg.forEach(function (keys,seg) { var docs=seg.view.content(keys); keys.forEach(function (k) { content[k]=docs[k] || []; }); });
  rows.forEach(function (r) {
    var lead=rpWindow_(r.text,q,size), extra='', top=0, have=new Set(tokens(lead));
    (content[r.source+':'+r.doc_id] || []).forEach(function (chunk) {
      if (chunk[0]===r.chunk_no) return;
      var win=rpWindow_(chunk[2],q,size), value=0;
      distinct_(tokens((chunk[1] || '')+' '+win)).forEach(function (w) {
        if (q.has(w)) value+=have.has(w)?0.35:1;
      });
      if (value>top) { top=value; extra=(chunk[1]?chunk[1]+': ':'')+win; }
    });
    if (size===RERANK_CHARS_ && top>=1.8) {
      var keep=Math.min(360,lead.length);
      lead=rpWindow_(lead,q,keep)+' … '+rpWindow_(extra,q,size-keep-3);
    }
    r.text=lead; r.extra=extra;
  });
  return rows;
}

// Ohne Modellwerte ergänzen nur starke Titelbelege die Fusion. Ein einzelnes
// generisches Wort einer längeren Frage darf die Rangfolge nicht verschieben.
function rpBackoff_(top,rp) {
  var score=new Map();
  top.forEach(function (k,i) {
    var bonus=rp.titleEvidence.has(k) && rp.titleRanks.has(k) ? 1/(8+rp.titleRanks.get(k)) : 0;
    score.set(k,1/(8+i)+bonus+0.12*(rp.support && rp.support[k] || 0));
  });
  return ovByFusion_(score);
}

// Nur innerhalb gleicher Modellwerte umsortieren. Der originale Fusionsrang
// bleibt für die optionale Mischung mit Gewicht a separat erhalten.
function rpTies_(arr, scores, rp) {
  if (!scores || !scores.size) return arr;
  var prev=new Map(); arr.forEach(function (k,i) { prev.set(k,i); });
  return arr.slice().sort(function (a,b) {
    var av=scores.has(a)?scores.get(a):-1, bv=scores.has(b)?scores.get(b):-1;
    return bv-av || (av<0?0:(rp.prior[b] || 0)-(rp.prior[a] || 0)) || prev.get(a)-prev.get(b);
  });
}

// Rückfallweg ohne aktive Nachtkonfiguration. Zweisprachige Suche auch hier,
// Titelkanal mit konservativer Schwelle, kein künstlicher Vektorscore.
function rpNative_(c, text, original, sources, exclude, found) {
  var so={sources:sources,exclude:exclude}, table=ovDocTable_(c,so);
  var english=enLanguage_(text)==='EN', intent=english?enIntent_(text):null;
  var title=rpTitles_(table,english?text:text+' '+original,english), order=[], docs={}, score=new Map();
  function include(list,weight) {
    var seen=new Set(), n=0;
    list.forEach(function (r) {
      var k=r.source+':'+r.doc_id;
      if (!table.at[k]) return;
      var d=docs[k] || (docs[k]=[]);
      if (d.length<2 && !d.some(function (x) { return x.chunk_no===r.chunk_no; })) d.push(r);
      if (seen.has(k)) return;
      seen.add(k);
      score.set(k,(score.get(k)||0)+weight/(8+(n++)));
    });
  }
  include(found.rows,1);
  if (original && original!==text) {
    try { include(c.access.filter(c.retriever.search(original,so).rows),0.92); }
    catch (e) { if (!(e instanceof SourceUnavailable || e instanceof LlmUnavailable)) throw e; }
  }
  var named=rpNamed_(text+' '+original).filter(function (k) { return !!table.at[k]; });
  var shortQuery=distinct_(tokens(text)).length<=3;
  title.keys.forEach(function (k,i) {
    if (shortQuery || title.evidence.has(k)) score.set(k,(score.get(k)||0)+(title.evidence.has(k)?1.18:0.38)/(8+enTitleRank_(title,i)));
  });
  var need=distinct_(named.concat(title.keys.slice(0,8))).filter(function (k) { return !docs[k]; });
  if (need.length) {
    var tmp={found:{},no:{}};
    ovRows_(table,need,tmp,null,score,text,need.length).forEach(function (r) { docs[r.source+':'+r.doc_id]=[r]; });
  }
  if(intent) Object.keys(docs).forEach(function(k){
    var lead=docs[k][0];
    if(lead && score.has(k)) score.set(k,score.get(k)+0.12*enSupport_(intent,lead.title,lead.text));
  });
  var pool=distinct_(named.concat(ovByFusion_(score))).filter(function (k) { return docs[k]; });
  var words=distinct_(tokens(text+' '+original));
  pool.slice(0,Math.max(RAG_RERANK_,found.candidates?found.candidates.length:0)).forEach(function (k) {
    docs[k].forEach(function (r,i) {
      r.lead=i===0; r.rrf=score.get(k)||0; r.rpMatch=(intent && enSupport_(intent,r.title,r.text)>=0.75) || title.evidence.has(k) && title.keys.indexOf(k)>=0 && title.keys.indexOf(k)<5;
      if (named.indexOf(k)>=0) r.by_key=true;
      var match=tokenSet(r.title+' '+r.text);
      var lexical=words.filter(function (w) { return match[w]; }).length/Math.max(1,words.length);
      r.cov=Math.max(r.cov || 0,lexical);
      order.push(r);
    });
  });
  found.rows=order; found.candidates=pool;
  return found;
}

// Für lange Jira-Texte: Anfang, wichtigste Bedingungen und Ende, ohne neue Modellaufrufe.
function rpQuestion_(text, original) {
  function compact(s,n) {
    var t=String(s || '').replace(/\s+/g,' ').trim();
    if (t.length<=n) return t;
    var a=Math.floor(n*0.48), b=Math.floor(n*0.22);
    var clauses=t.slice(a,-b).split(/(?<=[.!?;])\s+/).filter(function (x) {
      return /\b(must|shall|should|instead|only|except|never|not|nur|statt|außer|ohne|nicht|muss|soll|akzeptanzkriterien|acceptance)\b|\d+[% ]/i.test(x);
    });
    return t.slice(0,a)+' … '+clauses.join(' ').slice(0,n-a-b-6)+' … '+t.slice(-b);
  }
  return original ? compact(text,1080)+'\nOriginal: '+compact(original,890) : compact(text,1990);
}

// Wissensfragen: Auch bei einem reinen Titel- oder Kartentreffer ist nur ein
// tatsächlich vorhandener Originalabschnitt eine Quelle für die Antwort.
function rpOriginals_(c,rows,sources) {
  var wanted=new Map(), locations=new Map(), segs=c.retriever.segments_();
  rows.forEach(function (r) {
    var k=r.source+':'+r.doc_id;
    if (locations.has(k) || sources.indexOf(r.source)<0) return;
    for (var n=segs.length-1;n>=0;n--) {
      var seg=segs[n], m=seg.view.meta(), i=m.pos[k];
      if (i===undefined) continue;
      if (seg.mask[k] || !c.access.allows(m.src[i],m.id[i],m.sp[i])) break;
      if (!wanted.has(seg)) wanted.set(seg,[]);
      wanted.get(seg).push(k); locations.set(k,seg); break;
    }
  });
  var chunks={};
  wanted.forEach(function (keys,seg) {
    var docs=seg.view.content(keys);
    keys.forEach(function (k) { chunks[k]=docs[k] || []; });
  });
  return rows.filter(function (r) {
    var key=r.source+':'+r.doc_id;
    return (chunks[key] || []).some(function (t) {
      return t[0]===r.chunk_no && t[2] && t[2]===r.text;
    });
  });
}
