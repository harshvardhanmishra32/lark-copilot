import Foundation

// Keep speech corrections scoped to the surrounding engineering topic.
enum TechnicalContext {
    static let vocabulary = [
        "SQL", "read latency", "write throughput", "read queries", "write performance",
        "database index", "query plan", "B-tree", "foreign key", "primary key", "deadlock",
        "transaction", "replica", "queue", "stack", "array", "algorithm", "binary search",
        "time complexity", "space complexity", "sorted array", "cache", "cache invalidation",
        "cache hit", "cache miss", "thread", "process", "mutex", "semaphore", "byte",
        "HTTP", "TCP", "UDP", "API", "DNS", "hash table", "idempotency", "recursion"
    ]
    static func matches(_ pattern:String, _ text:String) -> Bool {
        text.range(of:pattern,options:[.caseInsensitive,.regularExpression]) != nil
    }
    static func corrected(_ raw:String) -> String {
        var text=raw
        func replace(_ pattern:String,_ replacement:String) {
            text=text.replacingOccurrences(of:pattern,with:replacement,options:[.regularExpression,.caseInsensitive])
        }
        if matches(#"\b(database|sql|index(es|ing)?|storage|disk|replica|cache|throughput|i/o)\b"#,text) {
            if !matches(#"\b(choose|choosing|pick|select|selecting|find|appropriate|correct|the|left or)\s+(the\s+)?right\s"#,text) {
                replace(#"\b(right|rite)\s+(?=performance|throughput|latency|amplification|operations?\b|speeds?\b|requests?\b)"#,"write ")
            }
            replace(#"\b(pre|reed|reid)\s+(?=queries\b|throughput\b|latency\b|operations?\b|requests?\b)"#,"read ")
        }
        if matches(#"\b(index(es)?|sql|database)\b"#,text) &&
            !matches(#"\b(free tier|billing|pricing|cost|quota|paid|plan|unlimited)\b"#,text) {
            replace(#"\bspeed(s)? (of|up) (free|pre|reed|reid)[\s‐‑–-]+(?=queries\b)"#,"speed$1 up read ")
        }
        if matches(#"\b(udp|ip|packet[s]?|networking|transport layer)\b"#,text) {
            replace(#"\b(dcp|t c p|t\.c\.p)\b"#,"TCP")
        }
        if matches(#"\b(look\s?up|collision|key|insert|bucket|complexity)\b"#,text) {
            replace(#"\bharsh (?=table[s]?\b|map[s]?\b|function[s]?\b)"#,"hash ")
        }
        if !matches(#"\b(money|finance|bank|financial|payment|balance|funds|revenue|flow|accounting|budget)\b"#,text) {
            replace(#"\bcash (?=miss(es)?\b|hits?\b|eviction\b|invalidation\b)"#,"cache ")
        }
        if matches(#"\b(array|algorithm|complexity|logarithmic|search)\b"#,text) {
            replace(#"\bbinary research\b"#,"binary search")
            if matches(#"\bbinary search\b"#,text) {replace(#"\bassorted array\b"#,"a sorted array")}
        }
        if matches(#"\b(cpu|memory|redis|server|browser|latency|database|disk)\b"#,text) && !matches(#"\b(money|finance|bank|financial|payment|balance|funds|revenue|flow|accounting|budget)\b"#,text) {
            replace(#"\bcash\b(?= (hit|miss|invalidat|evict|size|line|policy))"#,"cache")
        }
        if matches(#"\b(stack|fifo|lifo|enqueue|dequeue|message broker)\b"#,text) {
            replace(#"\b(cue|q)\b(?=\s*[?.!]|\s+(data structure|operations?\b))"#,"queue")
        }
        return text
    }

    // Small local reference notes. Only the matching subjects are included.
    static let notes:[(String,String)] = [
        (#"\b(index|indexes|indices|indexing|b.tree)\b"#,
         "Database indexes: a B-tree maps ordered keys to row locations. A selective lookup can avoid a table scan. Inserts, deletes and indexed updates usually cost extra writes to maintain index entries. Unindexed column updates need not change every index."),
        (#"\b(thread[s]?|processes)\b"#,
         "OS: separate processes usually have separate address spaces. Threads in one process share code and heap but have separate registers and stacks."),
        (#"\b(binary search|sorted array)\b"#,
         "Binary search halves a sorted random-access search range each step. Worst case O(log n) time. Iterative O(1) auxiliary space. Sorting an unsorted array is separate work."),
        (#"\b(stack|queue|fifo|lifo)\b"#,
         "Standard data structures: stack pushes and pops at one end (LIFO). FIFO queue enqueues at back, dequeues at front. Priority queues use priority order."),
        (#"\b(transactions?|atomicity)\b"#,
         "ACID: atomicity means all changes commit together or roll back. Isolation controls concurrent visibility. Durability protects committed changes."),
        (#"\b(cache|caching|redis)\b"#,
         "Cache hit serves a stored value, miss needs a lookup elsewhere. Stale copies require invalidation, expiry or refresh."),
        (#"\b(tcp|udp)\b"#,
         "TCP is an ordered reliable byte stream. UDP sends datagrams without guaranteed delivery or order."),
        (#"\b(hash table|hash map|hashmap)\b"#,
         "Hash tables: average constant-time lookup with good distribution and bounded load. Collisions may degrade performance.")
    ]
    static func prompt(_ text:String)->String {
        let facts=notes.compactMap { matches($0.0,text) ? $0.1 : nil }.prefix(2)
        return facts.isEmpty ? text : "Reference: "+facts.joined(separator:" ")+"\nQuestion: "+text
    }
}
