import Foundation

struct Today: Decodable {
    struct Queue: Decodable {
        let localDate: String
        let upcoming: [StudyBlock]
        let done: [StudyBlock]
    }

    let queue: Queue
    let goals: [StudyGoal]
    let progress: [GoalProgress]

    func goal(for block: StudyBlock) -> StudyGoal? {
        goals.first { $0.id == block.goalId }
    }
}

struct StudyBlock: Decodable, Identifiable {
    let id: String
    let goalId: String
    let skillId: String
    let type: String
    let minutes: Int
    let deadlineAt: Double?
    let chatId: String?

    var deadline: Date? { deadlineAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
}

struct StudyGoal: Decodable, Identifiable {
    struct Format: Decodable {
        struct Part: Decodable {
            let itemType: String?
            let itemCount: Int?
        }
        let parts: [Part]
    }

    let id: String
    let title: String
    let course: String?
    let skills: [Skill]
    let format: Format?

    var courseName: String { course ?? title }
    var isACT301: Bool {
        [course ?? "", title].contains {
            $0.range(of: #"\bACT\s*301\b"#, options: [.regularExpression, .caseInsensitive]) != nil
        }
    }
    var supportsWorkedProblems: Bool {
        format?.parts.contains { $0.itemType == "problem" && $0.itemCount == 3 } ?? false
    }
}

struct Skill: Decodable, Identifiable {
    let id: String
    let name: String
    let description: String?
    let partLabels: [String]
    let order: Int
}

struct GoalProgress: Decodable {
    struct SkillProgress: Decodable {
        let skillId: String
        let status: String
    }
    let goalId: String
    let skills: [SkillProgress]
}

struct StudyLaunch: Decodable, Hashable {
    let chatId: String
    let title: String
    let openingText: String
    let needsOpening: Bool

    init(chatId: String, title: String, openingText: String = "", needsOpening: Bool = false) {
        self.chatId = chatId
        self.title = title
        self.openingText = openingText
        self.needsOpening = needsOpening
    }
}

struct ChatRecord: Decodable {
    let id: String
    let title: String
    let messages: [ChatMessage]
    let turnInFlight: Bool
    let turnError: String?
}

struct ChatMessage: Decodable {
    struct Block: Decodable {
        let type: String
        let text: String?
    }

    let id: String?
    let role: String
    let text: String
    let stopReason: String?
    let errorMessage: String?

    var isVisible: Bool { (role == "user" || role == "assistant") && !text.isEmpty }

    private enum CodingKeys: String, CodingKey { case id, role, content, stopReason, errorMessage }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        id = try fields.decodeIfPresent(String.self, forKey: .id)
        role = try fields.decode(String.self, forKey: .role)
        stopReason = try fields.decodeIfPresent(String.self, forKey: .stopReason)
        errorMessage = try fields.decodeIfPresent(String.self, forKey: .errorMessage)
        if role != "user" && role != "assistant" {
            text = ""
        } else if let value = try? fields.decode(String.self, forKey: .content) {
            text = value
        } else {
            let blocks = try fields.decodeIfPresent([Block].self, forKey: .content) ?? []
            text = blocks.filter { $0.type == "text" }.compactMap(\.text).joined(separator: "\n\n")
        }
    }
}

struct ChatEvent: Decodable {
    let type: String
    let message: ChatMessage?
    let errorText: String?
}

struct Rehearsal: Decodable {
    struct Item: Decodable, Identifiable {
        let id: String
        let kind: String
        let question: String
        let choices: [String]?
    }

    struct Result: Decodable {
        struct Verdict: Decodable {
            let itemId: String
            let correct: Bool
            let solution: String
        }

        let score: Double
        let verdicts: [Verdict]
    }

    static let target = 0.80
    let id: String
    let items: [Item]
    let result: Result?

    func isComplete(_ answers: [String: String]) -> Bool {
        !items.isEmpty && items.allSatisfy { item in
            guard let answer = answers[item.id] else { return false }
            return !answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }
}
