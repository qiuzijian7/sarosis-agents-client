# Copyright (c) Sarosis. Licensed under the MIT License.
"""Optional offline comparison using a supplied ONNX encoder and its exact tokenizer."""
import json
import sys
import time
from pathlib import Path
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

model_dir, output_dir = map(Path, sys.argv[1:3])
fixture = json.loads((output_dir / 'vector-fixture.json').read_text(encoding='utf-8'))
lexical = json.loads((output_dir / 'lexical-results.json').read_text(encoding='utf-8'))
tokenizer = Tokenizer.from_file(str(model_dir / 'tokenizer.json'))
tokenizer.enable_truncation(max_length=512)
options = ort.SessionOptions()
options.intra_op_num_threads = 2
start = time.perf_counter()
session = ort.InferenceSession(str(model_dir / 'model_quantized.onnx'), options, providers=['CPUExecutionProvider'])
load_ms = (time.perf_counter() - start) * 1000

def encode(texts):
    encodings = tokenizer.encode_batch(texts)
    length = max(len(row.ids) for row in encodings)
    arrays = {
        'input_ids': np.array([row.ids + [0] * (length - len(row.ids)) for row in encodings], dtype=np.int64),
        'attention_mask': np.array([[1] * len(row.ids) + [0] * (length - len(row.ids)) for row in encodings], dtype=np.int64),
        'token_type_ids': np.zeros((len(texts), length), dtype=np.int64),
    }
    feed = {item.name: arrays[item.name] for item in session.get_inputs()}
    vectors = session.run(None, feed)[0][:, 0, :]
    return vectors / np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-12)

start = time.perf_counter()
docs = np.concatenate([encode([row['content'] for row in fixture['records'][offset:offset+16]]) for offset in range(0, len(fixture['records']), 16)])
index_ms = (time.perf_counter() - start) * 1000
results, hybrid, latencies = [], [], []
for query, lexical_row in zip(fixture['queries'], lexical['queries']):
    start = time.perf_counter()
    vector = encode(['为这个句子生成表示以用于检索相关文章：' + query['query']])[0]
    order = np.argsort(-(docs @ vector))
    ids = [fixture['records'][int(index)]['id'] for index in order[:10]]
    latencies.append((time.perf_counter() - start) * 1000)
    results.append({**query, 'ids': ids[:3]})
    scores = {}
    for ranking in [ids, lexical_row['ids']]:
        for rank, identifier in enumerate(ranking): scores[identifier] = scores.get(identifier, 0) + 1 / (60 + rank + 1)
    hybrid.append({**query, 'ids': sorted(scores, key=scores.get, reverse=True)[:3]})

def metrics(rows):
    return {'recallAt3': sum(row['expected'] in row['ids'] for row in rows) / len(rows),
            'lexicalRecallAt3': sum(row['expected'] in row['ids'] for row in rows if row['kind'] == 'lexical') / (len(rows)/2),
            'paraphraseRecallAt3': sum(row['expected'] in row['ids'] for row in rows if row['kind'] == 'paraphrase') / (len(rows)/2)}

report = {'model': 'Xenova/bge-small-zh-v1.5', 'pooling': 'CLS normalized', 'quantized': True,
          'dense': metrics(results), 'hybridRrf': metrics(hybrid), 'modelLoadMs': load_ms, 'indexBuildMs': index_ms,
          'p50LatencyMs': float(np.percentile(latencies, 50)), 'p95LatencyMs': float(np.percentile(latencies, 95)),
          'artifactBytes': (model_dir / 'model_quantized.onnx').stat().st_size,
          'crossProjectRetrievalRate': sum(any(identifier in fixture['crossIds'] for identifier in row['ids']) for row in results) / len(results),
          'staleFactRetrievalRate': sum(any(identifier in fixture['staleIds'] for identifier in row['ids']) for row in results) / len(results),
          'limits': ['Both retrieval methods use the same scoped, current-fact corpus', 'Small synthetic benchmark; no production generalization', 'Model answer-use was not evaluated']}
(output_dir / 'vector-results.json').write_text(json.dumps({'report': report, 'queries': results, 'hybrid': hybrid}, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps(report, ensure_ascii=True, indent=2))
