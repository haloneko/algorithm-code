#if __has_include(<bits/stdc++.h>)
#include <bits/stdc++.h>
#else
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <functional>
#include <iomanip>
#include <iostream>
#include <map>
#include <numeric>
#include <queue>
#include <set>
#include <sstream>
#include <stack>
#include <string>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>
#endif
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

using namespace std;

namespace core_runner {
void setup() {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
#endif
}

template<class T>
void read(T& value) {
    cin >> value;
}

void read(string& value) {
    size_t length = 0;
    cin >> length;
    cin.get();
    value.resize(length);
    if (length) cin.read(&value[0], length);
}

void read(char& value) {
    string text;
    read(text);
    value = text[0];
}

template<class T>
void read(vector<T>& values) {
    size_t size = 0;
    cin >> size;
    values.reserve(size);
    for (size_t i = 0; i < size && cin; ++i) {
        T value{};
        read(value);
        values.push_back(move(value));
    }
}

template<class T>
void write(ostream& out, const T& value) {
    out << value;
}

void write(ostream& out, const string& value) {
    out << '"';
    for (unsigned char c : value) {
        if (c < 32) {
            out << "\\u00" << hex << setw(2) << setfill('0') << int(c) << dec;
        } else {
            if (c == '\\' || c == '"') out << '\\';
            out << c;
        }
    }
    out << '"';
}

void write(ostream& out, char value) {
    write(out, string(1, value));
}

template<class T>
void write(ostream& out, const vector<T>& values) {
    out << '[';
    for (size_t i = 0; i < values.size(); ++i) {
        if (i) out << ',';
        write(out, values[i]);
    }
    out << ']';
}

template<class F>
auto run(F call, const char* marker) -> enable_if_t<!is_void<decltype(call())>::value> {
    ostringstream result;
    result << boolalpha << setprecision(17);
    write(result, call());
    cout << '\n' << marker << result.str() << '\n';
}

template<class F>
auto run(F call, const char* marker) -> enable_if_t<is_void<decltype(call())>::value> {
    call();
    cout << '\n' << marker << "null\n";
}
} // namespace core_runner
