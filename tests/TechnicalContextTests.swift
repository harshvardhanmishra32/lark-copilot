import Foundation
@main struct TechnicalContextTests {
    static func main() {
        let cases=[
            ("Do indexes speed up pre-queries?", "Do indexes speed up read queries?"),
            ("Does our SQL free tier speed up free queries?", "Does our SQL free tier speed up free queries?"),
            ("How do you estimate a cash miss in a financial database?", "How do you estimate a cash miss in a financial database?"),
            ("How does DCP differ from UDP?", "How does TCP differ from UDP?"),
            ("What is a DCP file?", "What is a DCP file?"),
            ("How can indexes speed of free queries?", "How can indexes speed up read queries?"),
            ("Does this SQL plan include free queries?", "Does this SQL plan include free queries?"),
            ("What is a cash miss?", "What is a cache miss?"),
            ("What is a cash miss in accounting?", "What is a cash miss in accounting?"),
            ("Explain lookup in a harsh table.", "Explain lookup in a hash table."),
            ("How does a database index affect right performance?", "How does a database index affect write performance?"),
            ("Does SQL speed up pre queries?", "Does SQL speed up read queries?"),
            ("How does the CPU handle a cash miss?", "How does the CPU handle a cache miss?"),
            ("How does a stack differ from a cue?", "How does a stack differ from a queue?"),
            ("Explain binary research on assorted array.", "Explain binary search on a sorted array."),
            ("Does the database have the right performance settings?", "Does the database have the right performance settings?"),
            ("What is a SQL right join?", "What is a SQL right join?"),
            ("How do you select the right index?", "How do you select the right index?"),
            ("Should you use cash to pay for a server?", "Should you use cash to pay for a server?"),
            ("When do I give an actor a cue?", "When do I give an actor a cue?"),
            ("Explain database pre-processing.", "Explain database pre-processing."),
            ("Why is this the right performance metric for storage?", "Why is this the right performance metric for storage?")
        ]
        for (raw,want) in cases {
            let actual=TechnicalContext.corrected(raw)
            precondition(actual==want,actual)
            precondition(TechnicalContext.corrected(actual)==actual)
        }
        precondition(TechnicalContext.prompt("Tell me about yourself.")=="Tell me about yourself.")
        precondition(TechnicalContext.prompt("Explain TCP").contains("datagrams"))
        precondition(!TechnicalContext.prompt("Explain TCP").contains("B-tree"))
        print("Passed",cases.count,"transcription cases, idempotence and reference selection")
    }
}
