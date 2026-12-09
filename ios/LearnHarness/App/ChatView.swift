import SwiftUI

struct ChatView: View {
    @State private var launch: StudyLaunch
    @State private var record: ChatRecord?
    @State private var liveMessages: [ChatMessage] = []
    @State private var draft = ""
    @State private var error: String?
    @State private var busy = false
    @State private var action: Task<Void, Never>?
    @State private var uncertainDelivery: (text: String, previousMatches: Int)?
    @State private var retryNavigation: Bool?
    let address: String
    let onBack: () -> Void

    init(launch: StudyLaunch, address: String, onBack: @escaping () -> Void) {
        _launch = State(initialValue: launch)
        self.address = address
        self.onBack = onBack
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    if let record {
                        ForEach(Array(record.messages.filter(\.isVisible).enumerated()), id: \.offset) { _, message in
                            messageView(message)
                        }
                    }
                    ForEach(Array(liveMessages.enumerated()), id: \.offset) { _, message in
                        messageView(message)
                    }
                    if busy {
                        ProgressView().accessibilityLabel("Waiting for the Mac")
                    }
                    if let error {
                        RequestErrorView(message: error) {
                            if let retryNavigation { navigate(next: retryNavigation) }
                            else { start { try await refresh($0) } }
                        }
                    }
                    Color.clear.frame(height: 1).id("bottom")
                }
                .padding()
            }
            .defaultScrollAnchor(.bottom)
            .onChange(of: liveMessages.last?.text) { _, _ in proxy.scrollTo("bottom") }
            .onChange(of: record?.messages.count) { _, _ in proxy.scrollTo("bottom") }
            .scrollDismissesKeyboard(.interactively)
        }
        .safeAreaInset(edge: .bottom) {
            HStack(alignment: .bottom) {
                TextField("Message", text: $draft, axis: .vertical)
                    .textFieldStyle(.roundedBorder)
                    .lineLimit(1...5)
                Button("Send", systemImage: "arrow.up.circle.fill", action: send)
                    .labelStyle(.iconOnly)
                    .font(.title2)
                    .disabled(busy || record == nil || record?.turnInFlight == true ||
                              uncertainDelivery != nil || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .padding()
            .background(.bar)
        }
        .navigationTitle(record?.title ?? launch.title)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden()
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button("Back to Today") { navigate(next: false) }
                    .disabled(busy && record?.turnInFlight != true)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("Next block") { navigate(next: true) }
                    .disabled(busy || record == nil || record?.turnInFlight == true)
            }
        }
        .onAppear { start { try await refresh($0) } }
        .onDisappear { action?.cancel() }
    }

    private func messageView(_ message: ChatMessage) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(message.role == "user" ? "You" : "LearnHarness")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Text(message.text)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(12)
        .background(message.role == "user" ? Color.accentColor.opacity(0.10) : Color.secondary.opacity(0.08),
                    in: RoundedRectangle(cornerRadius: 10))
    }

    private func start(_ operation: @escaping @MainActor (LearnHarnessAPI) async throws -> Void) {
        guard !busy else { return }
        busy = true
        error = nil
        action = Task { @MainActor in
            defer { busy = false }
            do {
                try await operation(LearnHarnessAPI(address: address))
            } catch is CancellationError {
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func refresh(_ api: LearnHarnessAPI) async throws {
        retryNavigation = nil
        let current = try await api.chat(launch.chatId)
        record = current
        liveMessages = []
        if let uncertain = uncertainDelivery {
            if matches(uncertain.text, in: current) > uncertain.previousMatches,
               draft.trimmingCharacters(in: .whitespacesAndNewlines) == uncertain.text {
                draft = ""
            }
            uncertainDelivery = nil
        }
        if current.turnInFlight {
            try await followReply(api)
        } else if current.messages.isEmpty && launch.needsOpening {
            try await api.send(launch.openingText, to: launch.chatId)
            try await followReply(api)
        } else {
            error = current.turnError
        }
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let record else { return }
        start { api in
            retryNavigation = nil
            uncertainDelivery = (text, matches(text, in: record))
            try await api.send(text, to: launch.chatId)
            uncertainDelivery = nil
            if draft.trimmingCharacters(in: .whitespacesAndNewlines) == text { draft = "" }
            try await followReply(api)
        }
    }

    private func matches(_ text: String, in record: ChatRecord) -> Int {
        record.messages.filter { $0.role == "user" && $0.text == text }.count
    }

    private func followReply(_ api: LearnHarnessAPI) async throws {
        var streamError: String?
        var partial: ChatMessage?
        var completed: [ChatMessage] = []
        let savedIds = Set(record?.messages.compactMap(\.id) ?? [])
        try await api.streamChat(launch.chatId) { event in
            if event.type == "error" { streamError = event.errorText }
            guard let message = event.message, message.role == "assistant",
                  message.id.map({ !savedIds.contains($0) }) ?? true else { return }
            switch event.type {
            case "message_update":
                partial = message.isVisible ? message : nil
            case "message_end":
                if message.isVisible { completed.append(message) }
                partial = nil
                if message.stopReason == "error" { streamError = message.errorMessage ?? "The reply failed." }
            default:
                break
            }
            liveMessages = completed + (partial.map { [$0] } ?? [])
        }
        let settled = try await api.chat(launch.chatId)
        record = settled
        liveMessages = []
        error = settled.turnError ?? streamError
    }

    private func navigate(next: Bool) {
        if busy {
            if !next && record?.turnInFlight == true { onBack() }
            return
        }
        if !next && record == nil {
            onBack()
            return
        }
        start { api in
            retryNavigation = next
            let following = try await api.leaveChat(launch.chatId, next: next)
            retryNavigation = nil
            guard let following, next else {
                onBack()
                return
            }
            launch = following
            record = nil
            liveMessages = []
            draft = ""
            uncertainDelivery = nil
            try await refresh(api)
        }
    }
}
